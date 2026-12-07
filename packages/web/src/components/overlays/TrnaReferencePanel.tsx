import React, { useEffect, useMemo, useRef, useState } from 'react';
import { referenceGenomeFromPhage } from '../../../../core/src/analysis/codon-reference';
import { TRNA_REFERENCE_LIMITS, parseTrnaReference, exportReferenceTrnaTable,
  type ReferenceTrnaExperiment } from '../../../../core/src/analysis/trna-reference';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { useLocalGenomes } from '../../db/local-genomes';
import { runCodonReferenceTask } from '../../workers/codon-reference.worker';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';

/** A supplied decoding model is kept distinct from codon-usage reference counts. */
export function TrnaReferencePanel(): React.ReactElement {
  const genomes = useLocalGenomes(state => state.genomes);
  const [selected, setSelected] = useState('');
  const [geneId, setGeneId] = useState('all');
  const [referenceText, setReferenceText] = useState('');
  const [analysisBusy, setBusy] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [status, setStatus] = useState('Supply a documented tRNA gene-copy and decoding reference.');
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const genome = genomes.find(item => item.phage.localGenome?.contentId === selected) ?? null;
  const input = useMemo(() => ({ genome, geneId, referenceText }), [genome, geneId, referenceText]);
  const [completed, setCompleted] = useState<{ input: typeof input; experiment: ReferenceTrnaExperiment; verified: boolean } | null>(null);
  const result = completed?.input === input ? completed : null;
  const busy = analysisBusy || libraryBusy;
  const reference = useMemo(() => {
    if (!referenceText.trim()) return { value: null, error: null };
    try { return { value: parseTrnaReference(referenceText), error: null }; }
    catch (cause) { return { value: null, error: cause instanceof Error ? cause.message : 'Invalid tRNA reference.' }; }
  }, [referenceText]);

  useEffect(() => {
    if (!genomes.some(item => item.phage.localGenome?.contentId === selected)) {
      setSelected(genomes[0]?.phage.localGenome?.contentId ?? ''); setGeneId('all');
    }
  }, [genomes, selected]);
  useEffect(() => {
    operation.current?.abort(); operation.current = null;
    setCompleted(null); setBusy(false); setError(null); setPage(0);
    setStatus('Run tRNA analysis after selecting the query and supplied reference.');
    return () => { operation.current?.abort(); operation.current = null; };
  }, [input]);
  const begin = () => {
    operation.current?.abort();
    const controller = new AbortController(); operation.current = controller;
    setBusy(true); setCompleted(null); setError(null); setPage(0);
    return controller;
  };
  const end = (controller: AbortController) => {
    if (operation.current === controller) { operation.current = null; setBusy(false); }
  };
  const fail = (controller: AbortController, cause: unknown) => {
    if (operation.current !== controller || controller.signal.aborted) return;
    setError(cause instanceof Error ? cause.message : 'tRNA analysis failed.');
    setStatus('No result was applied. Correct the input or retry.');
  };
  const worker = () => new Worker(new URL('../../workers/codon-reference.worker.ts', import.meta.url), { type: 'module' });
  const run = async () => {
    if (!genome) { setError('Import an annotated genome first.'); return; }
    const controller = begin(); setStatus('Reconstructing annotated CDS and applying the supplied decoding model…');
    try {
      const experiment = await runCodonReferenceTask(worker, { type: 'analyze-trna',
        genome: referenceGenomeFromPhage(genome.phage), sequence: genome.sequence, referenceText,
        options: { geneIds: geneId === 'all' ? null : [Number(geneId)] } }, controller.signal);
      if (operation.current !== controller || controller.signal.aborted) return;
      setCompleted({ input, experiment, verified: false });
      setStatus('tRNA-reference analysis complete. Export to preserve the exact model, query and evidence.');
    } catch (cause) { fail(controller, cause); }
    finally { end(controller); }
  };
  const load = async (file: File | undefined, kind: 'reference' | 'experiment') => {
    if (!file) return;
    const controller = begin(); setStatus(kind === 'reference' ? 'Reading the supplied reference locally…' : 'Recomputing the saved tRNA experiment…');
    try {
      const maximum = kind === 'reference' ? TRNA_REFERENCE_LIMITS.bytes : 10 * 1024 * 1024;
      if (file.size > maximum) throw new Error(`Input exceeds the ${maximum / 1024} KiB limit.`);
      const content = (await file.text()).replace(/^\uFEFF/, '');
      if (operation.current !== controller || controller.signal.aborted) return;
      if (kind === 'reference') { parseTrnaReference(content); setReferenceText(content); }
      else {
        const experiment = await runCodonReferenceTask(worker, { type: 'verify-trna', content }, controller.signal);
        if (operation.current !== controller || controller.signal.aborted) return;
        setCompleted({ input, experiment, verified: true });
        setStatus('Saved tRNA experiment recomputed: inputs, parameters and numerical evidence match.');
      }
    } catch (cause) { fail(controller, cause); }
    finally { end(controller); }
  };
  const restore = async (content: string, signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const controller = begin(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    setStatus('Recomputing the locally saved tRNA experiment…');
    try {
      const experiment = await runCodonReferenceTask(worker, { type: 'verify-trna', content }, controller.signal);
      if (operation.current !== controller || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      setCompleted({ input, experiment, verified: true });
      setStatus('Local tRNA experiment recomputed and verified against its saved inputs and scores.');
    } finally { signal.removeEventListener('abort', abort); end(controller); }
  };
  const cancel = () => {
    operation.current?.abort(); operation.current = null; setBusy(false); setCompleted(null);
    setStatus('Cancelled. No late result will replace the current input.');
  };
  const exportResult = (format: 'json' | 'tsv') => {
    if (!result) return;
    try {
      downloadString(format === 'json' ? serializeAnalysisRecord(result.experiment.record) : exportReferenceTrnaTable(result.experiment),
        format === 'json' ? 'trna-reference-experiment.json' : 'trna-reference-evidence.tsv',
        format === 'json' ? 'application/json' : 'text/tab-separated-values');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'tRNA export failed.'); }
  };
  const analysis = result?.experiment.analysis;
  const query = result?.experiment.record.inputs.find(item => item.id === 'annotations')?.data as { name?: string; accession?: string } | undefined;
  const rows = analysis?.genes.slice(page * 100, (page + 1) * 100) ?? [];

  return <section aria-label="Reference-backed tRNA adaptation" style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1rem', display: 'grid', gap: '.75rem' }}>
    <h3>Reference-backed tRNA adaptation</h3>
    <p>Calculate the tRNA adaptation index (tAI) using documented tRNA gene copies and explicitly supplied codon-decoding efficiencies. This sequence score does not establish expression, host range or infectivity. Original inputs stay local.</p>
    <SavedResearchPanel kind="trna-reference" suggestedName={`${query?.name ?? 'tRNA reference'} experiment`} disabled={analysisBusy}
      capture={result ? () => serializeAnalysisRecord(result.experiment.record) : null} restore={restore} onActivityChange={setLibraryBusy} />
    <fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}><legend>Query and supplied decoding reference</legend>
      <label>tRNA-analysis genome <select value={selected} onChange={event => { setSelected(event.target.value); setGeneId('all'); }}>
        {!genomes.length && <option value="">Import an annotated genome above</option>}
        {genomes.map(item => <option key={item.phage.localGenome!.contentId} value={item.phage.localGenome!.contentId}>{item.phage.name} · {item.phage.accession}</option>)}
      </select></label>
      <label>tRNA-analysis CDS <select value={geneId} onChange={event => setGeneId(event.target.value)}>
        <option value="all">All annotated CDS</option>
        {genome?.phage.genes.filter(gene => gene.type === 'CDS').map(gene => <option key={gene.id} value={gene.id}>{gene.locusTag ?? gene.name ?? `CDS ${gene.id}`} · {gene.strand}</option>)}
      </select></label>
      {genome && !genome.phage.genes.some(gene => gene.type === 'CDS') && <p>No CDS annotations are available. Import GenBank or embedded-FASTA GFF3 with deposited CDS annotations.</p>}
      <label>tRNA reference JSON file <input type="file" accept=".json,application/json" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void load(file, 'reference'); }} /></label>
      <label>Paste tRNA reference JSON <textarea rows={6} value={referenceText} spellCheck={false} placeholder="Your attributed tRNA gene-copy and decoding reference" onChange={event => {
        if (new TextEncoder().encode(event.target.value).length > TRNA_REFERENCE_LIMITS.bytes) { setError('tRNA reference exceeds 512 KiB.'); return; }
        setReferenceText(event.target.value);
      }} style={{ width: '100%', fontFamily: 'var(--font-mono)' }} /></label>
      <details><summary>tRNA reference format and coverage</summary>
        <p>Gene copies must be nonnegative integers or null for unknown. Anticodons use RNA letters in the 5′→3′ direction. Supply each codon’s recognized isoacceptors and efficiencies from 0 to 1; the program does not infer wobble recognition from the anticodon. NCBI genetic codes 1 and 11 are supported.</p>
        <p>The fragment below illustrates the format only. Complete all 60 non-methionine sense-codon rows for a globally normalized tAI. An empty row declares no recognition; an omitted row or unknown referenced copy count is unavailable. Complete initiators, methionine and stop codons are excluded from query scores. Query tables 1 and 11 have compatible elongation codons.</p>
        <pre style={{ overflowX: 'auto' }}>{`{"format":"phage-explorer-trna-reference","version":1,
 "name":"Your tRNA reference","organism":"Your organism","geneticCode":11,
 "source":{"citation":"Your gene-copy source","version":"Your release",
   "units":"gene-copies","copyNumberDefinition":"Your counting definition"},
 "isoacceptors":[{"id":"lys-UUU","anticodon":"UUU","aminoAcid":"K","geneCopies":2}],
 "decoding":{"citation":"Your decoding evidence","version":"Your model version",
   "codons":{"AAA":[{"trnaId":"lys-UUU","efficiency":1}]}},
 "zeroWeightPolicy":"unavailable"}`}</pre>
        <p>Choose zeroWeightPolicy "unavailable" or explicitly declare "geometric-mean" to replace known zero weights using the geometric mean of positive weights. The latter is a modeling assumption recorded in every export; it never fills missing evidence.</p>
      </details>
      {reference.error && <p role="alert">{reference.error}</p>}
      {reference.value && <p>{reference.value.name} · {reference.value.organism} · {reference.value.source.version}. Gene-copy source: {reference.value.source.citation}. Decoding source: {reference.value.decoding.citation} ({reference.value.decoding.version}).</p>}
      <button type="button" className="btn btn-primary" disabled={!genome || !reference.value} onClick={() => void run()}>Analyze against tRNA reference</button>
    </fieldset>
    <label>Reopen and verify tRNA experiment <input type="file" accept=".json,application/json" disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void load(file, 'experiment'); }} /></label>
    {analysisBusy && <button type="button" onClick={cancel}>Cancel tRNA analysis</button>}
    <p role="status" aria-live="polite">{status}</p>
    {error && <p role="alert">{error}</p>}
    {analysis && result && <section aria-label="tRNA adaptation results">
      <h4>{result.verified ? 'Verified saved tRNA experiment' : 'tRNA-reference analysis'}: {query?.name} · {query?.accession}</h4>
      <p>Reference: {analysis.reference.name} · {analysis.reference.organism} · {analysis.reference.source.version}. {analysis.reference.source.citation}</p>
      <p>Pooled tAI: <strong>{analysis.summary.tai === null ? 'Unavailable' : analysis.summary.tai.toFixed(6)}</strong>. Fully scored CDS: {analysis.summary.scoredGenes}/{analysis.summary.totalGenes}; eligible codons in those CDS: {analysis.summary.scoredCodons.toLocaleString()}. The pooled value is the codon-weighted geometric mean over fully scorable CDS only.</p>
      <p>Validated query CDS: {analysis.summary.validatedGenes}/{analysis.summary.totalGenes}. Covered codons: {analysis.summary.coveredCodons}/{analysis.summary.eligibleCodons}; unavailable codons: {analysis.summary.unavailableCodons}; zero-weight replacements in fully scored CDS: {analysis.summary.zeroReplacedCodons}. Zero-weight policy: {analysis.reference.zeroWeightPolicy}.</p>
      <p>Known reference weights: {analysis.referenceCoverage.knownCodons}/{analysis.referenceCoverage.totalCodons}; usable relative weights: {analysis.referenceCoverage.scoredCodons}/{analysis.referenceCoverage.totalCodons}. {analysis.referenceCoverage.reasons.join(' ')}</p>
      <details><summary>Complete codon decoding weights</summary><div style={{ overflowX: 'auto' }}><table>
        <thead><tr><th scope="col">Codon</th><th scope="col">Amino acid</th><th scope="col">Absolute weight</th><th scope="col">Relative weight</th><th scope="col">Status</th></tr></thead>
        <tbody>{analysis.weights.map(weight => <tr key={weight.codon}><td>{weight.codon}</td><td>{weight.aminoAcid}</td>
          <td>{weight.absoluteWeight ?? 'Unavailable'}</td><td>{weight.relativeWeight === null ? 'Unavailable' : weight.relativeWeight.toPrecision(6)}</td><td>{weight.status}</td></tr>)}</tbody>
      </table></div></details>
      <p>Decoding model: {analysis.reference.decoding.citation} ({analysis.reference.decoding.version}). Gene-copy definition: {analysis.reference.source.copyNumberDefinition}. These supplied assumptions are retained in the complete exports.</p>
      <div style={{ overflowX: 'auto', maxHeight: '24rem' }}><table style={{ width: '100%', textAlign: 'left', fontSize: '.8rem' }}>
        <caption>tRNA-relative scores and query CDS exclusions (100 rows per page)</caption>
        <thead><tr><th scope="col">CDS</th><th scope="col">tAI</th><th scope="col">Scored / eligible codons</th><th scope="col">Status</th></tr></thead>
        <tbody>{rows.map(gene => <tr key={gene.geneId}><td>{gene.label}</td><td>{gene.tai === null ? 'Unavailable' : gene.tai.toFixed(6)}</td>
          <td>{gene.scoredCodons}/{gene.eligibleCodons}</td><td>{gene.reasons.join(' ') || 'Scored'}</td></tr>)}</tbody>
      </table></div>
      <div><button type="button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>Previous tRNA CDS page</button>{' '}
        <span>Page {page + 1} of {Math.max(1, Math.ceil(analysis.genes.length / 100))}</span>{' '}
        <button type="button" disabled={(page + 1) * 100 >= analysis.genes.length} onClick={() => setPage(value => value + 1)}>Next tRNA CDS page</button></div>
      <button type="button" onClick={() => exportResult('json')}>Export tRNA experiment</button>{' '}
      <button type="button" onClick={() => exportResult('tsv')}>Export complete tRNA evidence TSV</button>
      <p>The JSON contains private genome bases, annotations and the exact supplied reference. Reopening verifies recomputation; it does not independently validate the biological reference.</p>
      <AnalysisRecordDetails record={result.experiment.record} />
    </section>}
  </section>;
}
