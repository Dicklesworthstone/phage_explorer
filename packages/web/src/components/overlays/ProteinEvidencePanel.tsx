import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import type { ProteinSurfaceResult } from '../../../../core/src/analysis/protein-surface';
import { prepareProteinCoordinateInput, validateProteinCoordinateInput, parseProteinAlignmentFasta, type ProteinCoordinateInput, type ProteinReferenceBundle, type ProteinReferenceInputs, type ProteinAlignmentInput } from '../../../../core/src/protein-reference';
import type { PhageFull } from '../../../../core/src/types';
import { mapCdsResidueRange } from '../../../../core/src/phase-portraits';
import { exportProteinStructureTsv, exportProteinAlignmentTsv, type ProteinStructureOptions,
  type ProteinAlignmentExperiment, exportProteinCoordinateTsv, type ProteinCoordinateExperiment } from '../../../../core/src/analysis/tail-fiber-structure';
import { ProteinEvidenceSession, readProteinEvidenceFile, captureProteinGenomicCds, type ProteinCdsRepository, type ProteinEvidenceExperiment, type ProteinEvidenceOrigin } from '../../workers/ProteinEvidenceSession';
import { replaySavedResearch } from '../../db/research-storage';
import { useLocalGenomes } from '../../db/local-genomes';
import { usePhageStore } from '../../store';
import { SavedResearchPanel } from './SavedResearchPanel';
import { ProteinSuperpositionPanel } from './ProteinSuperpositionPanel';
import { OverlayStatCard, OverlayStatGrid } from './primitives';

function download(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
const shown = (value: number | null, digits = 0) => value === null ? 'unavailable' : digits ? value.toFixed(digits) : String(value);

export function ProteinEvidenceResults({ experiment, origin, verified }: {
  experiment: ProteinEvidenceExperiment; origin: ProteinEvidenceOrigin; verified: boolean;
}): React.ReactElement {
  const { result, record, options, reference } = experiment;
  const [start, setStart] = useState(1);
  const [exportError, setExportError] = useState<string | null>(null);
  useEffect(() => { setStart(1); setExportError(null); }, [record.resultId]);
  const first = Math.max(1, Math.min(result.protein.length, Number.isSafeInteger(start) ? start : 1));
  const rows = result.residues.slice(first - 1, first + 24);
  const filename = 'protein-evidence-' + result.protein.accession.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) + '-' + record.resultId.slice(0, 12);
  const save = (section: 'json' | 'residues' | 'contacts') => {
    try {
      download(section === 'json' ? serializeAnalysisRecord(record) : exportProteinStructureTsv(record, section),
        filename + (section === 'json' ? '.json' : '-' + section + '.tsv'),
        section === 'json' ? 'application/json' : 'text/tab-separated-values');
      setExportError(null);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const interchain = !result.chain ? 'unavailable' : options.contactScope === 'chain' ? 'not compared' : String(result.coverage.interchainContacts);
  return <section aria-label="Protein evidence results">
    <h4>{result.protein.accession}: reference-derived residue evidence</h4>
    {origin.kind === 'current-cds'
      ? <p>Verified against the loaded genome {origin.genomeAccession}, CDS {origin.geneId}, deposited protein {origin.proteinAccession}.</p>
      : <p>Standalone {origin.kind === 'saved-experiment' ? 'saved experiment' : 'reference file'}: {origin.name}. This result describes its embedded protein reference; no current genome or selected CDS was verified.</p>}
    <p>{verified ? 'Fresh replay verified.' : 'Fresh analysis.'} {result.protein.length} complete protein residues; {result.alignment.rows} alignment rows.
      {' '}Unweighted entropy uses observed amino acids, excludes gaps, and requires at least two observations.</p>
    <OverlayStatGrid columns={4}>
      <OverlayStatCard label="Residues with entropy" value={result.coverage.entropyResidues + ' / ' + result.coverage.proteinResidues} />
      <OverlayStatCard label="Observed C-alpha residues" value={result.coverage.coordinateResidues + ' / ' + result.coverage.proteinResidues} />
      <OverlayStatCard label="Within-chain pairs" value={result.chain ? result.coverage.intrachainContacts : 'unavailable'} />
      <OverlayStatCard label="Between-chain pairs" value={interchain} />
    </OverlayStatGrid>
    <p>{result.chain
      ? 'PDB ' + result.chain.pdbId + ', revision ' + result.chain.entryVersion + ', assembly ' + result.chain.assemblyId +
        '; label chain ' + result.chain.labelAsymId + ', author chain ' + result.chain.authAsymId +
        '; source protein interval ' + result.chain.start + '–' + result.chain.end + '.'
      : 'No chain selected: geometry is unavailable; alignment evidence is retained.'}</p>
    <p>Distance cutoff {options.contactCutoffAngstrom} Å; within-chain sequence separation ≥ {options.minSequenceSeparation} residues;
      {' '}{options.contactScope === 'assembly' ? 'selected chain versus other supplied chains in the same assembly frame' : 'selected chain only'}.
      {' '}Zero pairs means none met these settings among the supplied observed C-alpha atoms.</p>
    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
      <button type="button" onClick={() => save('json')}>Export protein experiment JSON</button>
      <button type="button" onClick={() => save('residues')}>Export residue TSV</button>
      <button type="button" onClick={() => save('contacts')}>Export contact TSV</button>
    </div>
    {exportError && <p role="alert">{exportError}</p>}
    <h4>Residue inspector</h4>
    <label>First protein residue <input aria-label="First protein residue" type="number" min={1} max={result.protein.length}
      value={first} onChange={event => setStart(Number(event.target.value))} /></label>
    <button type="button" disabled={first === 1} onClick={() => setStart(Math.max(1, first - 25))}>Previous residues</button>
    <button type="button" disabled={first + 24 >= result.protein.length} onClick={() => setStart(Math.min(result.protein.length, first + 25))}>Next residues</button>
    <p>Showing protein positions {first}–{Math.min(first + 24, result.protein.length)}. TSV contains every residue. Protein, alignment-column and label-sequence positions are one-based; author numbering and insertion codes retain the deposited labels.</p>
    <div style={{ overflowX: 'auto' }}>
      <table>
        <caption>Observed alignment and coordinate coverage per protein residue</caption>
        <thead><tr><th>Protein position</th><th>AA</th><th>Alignment column</th><th>Observed / rows</th><th>Gaps</th><th>Entropy (bits)</th><th>Label / author residue</th><th>Within-chain neighbors</th><th>Other-chain neighbors</th><th>Nearest compared CA (Å)</th></tr></thead>
        <tbody>{rows.map(residue => <tr key={residue.position}>
          <td>{residue.position}</td><td>{residue.aminoAcid}</td>
          <td>{residue.alignment?.column ?? 'unavailable'}</td>
          <td>{residue.alignment ? residue.alignment.observed + ' / ' + residue.alignment.total : 'unavailable'}</td>
          <td>{residue.alignment?.gaps ?? 'unavailable'}</td>
          <td>{shown(residue.alignment?.entropyBits ?? null, 4)}</td>
          <td>{residue.coordinate ? residue.coordinate.labelSeqId + ' / ' + residue.coordinate.authSeqId + residue.coordinate.insertionCode : 'unavailable'}</td>
          <td>{shown(residue.intrachainNeighbors)}</td>
          <td>{options.contactScope === 'chain' ? 'not compared' : shown(residue.interchainNeighbors)}</td>
          <td>{shown(residue.nearestNonlocalDistanceAngstrom, 3)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <details>
      <summary>Observed contact pairs ({result.contacts.length})</summary>
      <p>Showing at most 100 pairs; contact TSV contains all accepted pairs and their complete chain/residue identities.</p>
      <div style={{ overflowX: 'auto' }}><table>
        <caption>Observed C-alpha pairs within the requested cutoff</caption>
        <thead><tr><th>Kind</th><th>Query protein / chain / position</th><th>Partner protein / chain / position</th><th>Distance (Å)</th></tr></thead>
        <tbody>{result.contacts.slice(0, 100).map((contact, index) => <tr key={index}>
          <td>{contact.kind}</td><td>{contact.query.proteinId} / {contact.query.labelAsymId} / {contact.query.proteinPosition}</td>
          <td>{contact.partner.proteinId} / {contact.partner.labelAsymId} / {contact.partner.proteinPosition}</td>
          <td>{contact.distanceAngstrom.toFixed(3)}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
    <details>
      <summary>Method, sources and limitations</summary>
      <p>{record.method.id}, version {record.method.version}. {record.method.implementation}</p>
      <ul>{result.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
      <ul>{reference.sources.map(source => <li key={source.id}>
        <a href={source.uri} target="_blank" rel="noreferrer">{source.id}</a>: {source.version}; {source.license}
      </li>)}</ul>
      <p>Reference identity: {reference.bundleSha256}</p><p>Result identity: {record.resultId}</p>
    </details>
  </section>;
}


export function ProteinAlignmentResults({ experiment, verified }: {
  experiment: ProteinAlignmentExperiment; verified: boolean;
}): React.ReactElement {
  const { input, result, record } = experiment;
  const [start, setStart] = useState(1), [error, setError] = useState<string | null>(null);
  useEffect(() => { setStart(1); setError(null); }, [record.resultId]);
  const first = Math.max(1, Math.min(result.protein.length, Number.isSafeInteger(start) ? start : 1));
  const rows = result.residues.slice(first - 1, first + 24);
  const filename = 'protein-alignment-' + result.protein.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) + '-' + record.resultId.slice(0, 12);
  const save = (format: 'json' | 'tsv') => {
    try {
      download(format === 'json' ? serializeAnalysisRecord(record) : exportProteinAlignmentTsv(record), filename + '.' + format,
        format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Supplied protein alignment results">
    <h4>{input.name}: observed protein alignment diversity</h4>
    <p>{input.source.kind === 'demo' ? 'User-declared teaching demonstration.' : 'User-supplied local alignment.'}
      {' '}{verified ? 'Fresh replay verified.' : 'Fresh analysis.'} Target record: {result.protein.id}
      {result.protein.description ? ' — ' + result.protein.description : ''}.</p>
    <p>Declared source: {input.source.description}. Reference: {input.source.reference ?? 'No citation supplied'}.
      {' '}These are supplied labels and attribution; no current genome, accession or CDS mapping has been verified.</p>
    <OverlayStatGrid columns={4}>
      <OverlayStatCard label="Target residues" value={result.protein.length} />
      <OverlayStatCard label="Residues with entropy" value={result.coverage.entropyResidues + ' / ' + result.protein.length} />
      <OverlayStatCard label="Alignment rows / columns" value={result.alignment.rows + ' / ' + result.alignment.columns} />
      <OverlayStatCard label="Unknown target residues" value={result.coverage.unknownTargetResidues} />
    </OverlayStatGrid>
    <p>Each canonical amino acid contributes one observation. Gaps and X/B/Z/J are excluded and counted separately.
      {' '}Entropy is unavailable with fewer than two observations; zero means every observed amino acid is the same.
      {' '}This alignment supplies no structural geometry or host-interaction evidence.</p>
    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
      <button type="button" onClick={() => save('json')}>Export alignment experiment JSON</button>
      <button type="button" onClick={() => save('tsv')}>Export alignment residue TSV</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <label>First aligned protein residue <input aria-label="First aligned protein residue" type="number" min={1} max={result.protein.length}
      value={first} onChange={event => setStart(Number(event.target.value))} /></label>
    <button type="button" disabled={first === 1} onClick={() => setStart(Math.max(1, first - 25))}>Previous alignment residues</button>
    <button type="button" disabled={first + 24 >= result.protein.length} onClick={() => setStart(Math.min(result.protein.length, first + 25))}>Next alignment residues</button>
    <p>Showing target positions {first}–{Math.min(first + 24, result.protein.length)}. Target positions and alignment columns are one-based.
      {' '}JSON and TSV retain every target residue, including missing observations.</p>
    <div style={{ overflowX: 'auto' }}><table>
      <caption>Observed amino-acid counts and diversity per target residue</caption>
      <thead><tr><th>Target position</th><th>AA</th><th>Alignment column</th><th>Observed / rows</th><th>Gaps</th><th>Unknowns</th><th>Counts</th><th>Entropy (bits)</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.position}>
        <td>{row.position}</td><td>{row.aminoAcid}</td><td>{row.column}</td><td>{row.observed} / {row.total}</td>
        <td>{row.gaps}</td><td>{row.unknown}</td><td>{Object.entries(row.counts).map(([aa, count]) => aa + ':' + count).join(', ') || 'No observations'}</td>
        <td>{shown(row.entropyBits, 4)}</td>
      </tr>)}</tbody>
    </table></div>
    <details><summary>Alignment method, attribution and limitations</summary>
      <p>{record.method.id}, version {record.method.version}. {record.method.implementation}</p>
      <ul>{result.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
      <p>Input identity: {record.inputs[0].sha256}</p><p>Result identity: {record.resultId}</p>
    </details>
  </section>;
}

/** An ordinary local MSA is independent of the optional mapped-complex input. */
function ProteinAlignmentWorkbench({ context }: { context: object }): React.ReactElement {
  const session = useMemo(() => new ProteinEvidenceSession(() => new Worker(new URL('../../workers/protein-evidence.worker.ts', import.meta.url), { type: 'module' })), []);
  const [revision, setRevision] = useState(0), [proteinId, setProteinId] = useState('');
  const scope = useMemo(() => ({ context, revision }), [context, revision]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const state = snapshot.scope === scope ? snapshot : null;
  const [storageBusy, setStorageBusy] = useState(false);
  const busy = !!state?.busy || storageBusy;
  const [loaded, setLoaded] = useState<{ context: object; input: ProteinAlignmentInput; origin: Extract<ProteinEvidenceOrigin, { name: string }> } | null>(null);
  const [description, setDescription] = useState(''), [reference, setReference] = useState(''), [demonstration, setDemonstration] = useState(false);
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { session.setScope(scope); }, [session, scope]);
  useEffect(() => {
    if (snapshot.scope !== scope || !snapshot.alignment || !snapshot.origin || snapshot.origin.kind === 'current-cds') return;
    setLoaded({ context, input: snapshot.alignment, origin: snapshot.origin });
    setProteinId(snapshot.alignmentAccepted?.options.proteinId ?? snapshot.alignment.rows[0].id);
  }, [snapshot.scope, snapshot.alignment, snapshot.alignmentAccepted, snapshot.origin, scope, context]);
  const current = loaded?.context === context ? loaded : null;
  const read = (file: File, replay: boolean) => {
    const source: ProteinAlignmentInput['source'] = { kind: demonstration ? 'demo' : 'local',
      description: description.trim() || file.name, reference: reference.trim() || null };
    void session.run(scope, async () => replay
      ? { kind: 'replay-alignment', content: await readProteinEvidenceFile(file, 'experiment') }
      : { kind: 'inspect-alignment', content: await readProteinEvidenceFile(file, 'alignment'), name: file.name, source },
    { kind: replay ? 'saved-experiment' : 'reference-file', name: file.name });
  };
  const select = (id: string) => { session.cancel(); setRevision(value => value + 1); setProteinId(id); };
  return <section aria-label="Supplied protein alignment workbench">
    <h4>Analyze your own aligned protein FASTA</h4>
    <p>Load 2–256 already aligned protein records to measure observed amino-acid diversity. No structure, embedding or known binding partner is required.
      {' '}Use canonical amino acids, X/B/Z/J for unknown residues and - for gaps. Files stay in this browser.</p>
    <fieldset disabled={busy}>
      <legend>Attribution for the next FASTA import</legend>
      <label>Alignment source description <input aria-label="Alignment source description" value={description} maxLength={512}
        placeholder="Defaults to the selected filename" onChange={event => setDescription(event.target.value)} /></label>
      <label>Alignment source citation <input aria-label="Alignment source citation" value={reference} maxLength={512}
        placeholder="Optional source, publication or notebook reference" onChange={event => setReference(event.target.value)} /></label>
      <label><input type="checkbox" checked={demonstration} onChange={event => setDemonstration(event.target.checked)} /> Synthetic teaching alignment</label>
      <label>Load aligned protein FASTA <input aria-label="Load aligned protein FASTA" type="file" accept=".fa,.faa,.fasta,.fas,.afa,.txt,text/plain"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, false); }} /></label>
      <label>Replay alignment experiment JSON <input aria-label="Replay alignment experiment JSON" type="file" accept=".json,application/json"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, true); }} /></label>
    </fieldset>
    <p>Attribution fields apply when a FASTA is loaded; saved experiments retain their embedded attribution. Limits: 2 MiB, 20,000 columns and 1,000,000 alignment cells.</p>
    {current && <p>Loaded alignment: {current.input.name} · {current.input.rows.length} records · {current.input.rows[0].alignedSequence.length} columns.
      {' '}Source: {current.input.source.description}; {current.input.source.kind === 'demo' ? 'teaching demonstration' : 'local data'}.
      {' '}It is independent of the current genome and selected gene.</p>}
    <fieldset disabled={!current || busy}>
      <legend>Target protein record</legend>
      <label>Alignment target protein <select aria-label="Alignment target protein" value={proteinId} onChange={event => select(event.target.value)}>
        {current?.input.rows.map(row => <option key={row.id} value={row.id}>{row.id}{row.description ? ' — ' + row.description : ''}</option>)}
      </select></label>
      <button type="button" disabled={!current || !proteinId} onClick={() => {
        if (current && proteinId) void session.run(scope, { kind: 'analyze-alignment', input: current.input, options: { proteinId } },
          { kind: 'reference-file', name: current.origin.name });
      }}>Analyze supplied protein alignment</button>
    </fieldset>
    {state?.busy && <button type="button" onClick={session.cancel}>Cancel alignment analysis</button>}
    {state?.phase && <p aria-live="polite">{state.phase}</p>}
    {state?.error && <p role="alert">{state.error}</p>}
    <SavedResearchPanel kind="protein-alignment" suggestedName={(state?.alignmentAccepted?.input.name ?? 'Protein alignment') + ' · diversity'}
      capture={state?.alignmentAccepted ? () => serializeAnalysisRecord(state.alignmentAccepted!.record) : null}
      disabled={!!state?.busy} onActivityChange={setStorageBusy}
      restore={(content, signal) => replaySavedResearch(signal, {
        run: () => session.run(scope, { kind: 'replay-alignment', content }, { kind: 'saved-experiment', name: 'Saved protein alignment' }),
        cancel: session.cancel, error: () => session.getSnapshot().error,
      })} />
    {state?.alignmentAccepted && <ProteinAlignmentResults experiment={state.alignmentAccepted} verified={state.verified} />}
  </section>;
}

/** Surface areas describe supplied atoms, with missing-atom coverage explicit. */
function ProteinSurfaceResults({ surface }: { surface: ProteinSurfaceResult }): React.ReactElement {
  const [start, setStart] = useState(0);
  useEffect(() => setStart(0), [surface]);
  const first = Math.min(start, Math.max(0, surface.residues.length - 1));
  const rows = surface.residues.slice(first, first + 25);
  const area = (value: number | null) => value === null ? 'not compared' : value.toFixed(3) + ' Å²';
  return <section aria-label="Solvent-accessible surface results">
    <h5>Solvent-accessible and buried surface area</h5>
    <p>Shrake–Rupley surface sampling with Bondi heavy-atom radii; probe {surface.probeRadiusAngstrom} Å;
      {' '}{surface.pointsPerAtom.toLocaleString()} points per atom. Areas describe the supplied atoms in the selected model and conformers.</p>
    <OverlayStatGrid columns={3}>
      <OverlayStatCard label="Query isolated SASA" value={area(surface.queryIsolatedSasaAngstrom2)} />
      <OverlayStatCard label="Partner group isolated SASA" value={area(surface.partnersIsolatedSasaAngstrom2)} />
      <OverlayStatCard label="Supplied complex SASA" value={area(surface.complexSasaAngstrom2)} />
    </OverlayStatGrid>
    <OverlayStatGrid columns={2}>
      <OverlayStatCard label="Total buried SASA" value={area(surface.totalBuriedSasaAngstrom2)} />
      <OverlayStatCard label="Interface area (half total burial)" value={area(surface.interfaceAreaAngstrom2)} />
    </OverlayStatGrid>
    <p>{surface.totalBuriedSasaAngstrom2 === null
      ? 'Query-chain scope: no query-to-partner burial was evaluated.'
      : 'Total burial is isolated query SASA plus isolated partner-group SASA minus complex SASA. Partners remain together as one group when the query is removed; interface area is half the total burial.'}
      {' '}These sampled areas do not establish binding affinity or a biological assembly.</p>
    <p>{surface.coverage.selectedChains} selected chains; {surface.coverage.residuesWithHeavyAtoms} / {surface.coverage.proteinResidues} supplied residues have heavy atoms.
      {' '}{surface.coverage.completeResidues} residues have all standard heavy-atom names; {surface.coverage.incompleteResidues} are incomplete;
      {' '}{surface.coverage.missingResidues} have no heavy atoms.</p>
    <p>{surface.coverage.heavyAtoms} selected heavy atoms; {surface.coverage.observedStandardHeavyAtoms} / {surface.coverage.expectedStandardHeavyAtoms} standard heavy atoms observed;
      {' '}{surface.coverage.terminalOxygens} optional terminal OXT atoms. Omitted: {surface.coverage.hydrogensOmitted} hydrogen/deuterium atoms,
      {' '}{surface.coverage.zeroOccupancyAtoms} zero-occupancy atoms and {surface.coverage.omittedAlternateAtoms} alternate atoms.</p>
    <button type="button" disabled={first === 0} onClick={() => setStart(Math.max(0, first - 25))}>Previous surface residues</button>
    <button type="button" disabled={first + 25 >= surface.residues.length} onClick={() => setStart(first + 25)}>Next surface residues</button>
    <p>Showing observed surface residues {surface.residues.length ? first + 1 : 0}–{Math.min(first + 25, surface.residues.length)} of {surface.residues.length}.
      {' '}Surface TSV includes every observed selected query and partner residue. Residues without atoms have unavailable area and are counted separately.</p>
    <div style={{ overflowX: 'auto' }}><table>
      <caption>Supplied heavy-atom coverage and sampled residue surface area</caption>
      <thead><tr><th>Component / protein</th><th>Label / author chain</th><th>Protein position / AA</th><th>Label / author residue</th>
        <th>Standard atoms observed / expected</th><th>Missing standard atoms</th><th>Isolated SASA (Å²)</th><th>Complex SASA (Å²)</th><th>Buried SASA (Å²)</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.labelAsymId + ':' + row.labelSeqId}>
        <td>{row.component} / {row.proteinId}</td><td>{row.labelAsymId} / {row.authAsymId}</td>
        <td>{row.proteinPosition} / {row.aminoAcid}</td><td>{row.labelSeqId} / {row.authSeqId}{row.insertionCode}</td>
        <td>{row.observedStandardHeavyAtoms} / {row.expectedStandardHeavyAtoms}</td><td>{row.missingAtomNames.join(', ') || 'none'}</td>
        <td>{row.isolatedSasaAngstrom2.toFixed(3)}</td><td>{row.complexSasaAngstrom2.toFixed(3)}</td><td>{row.buriedSasaAngstrom2.toFixed(3)}</td>
      </tr>)}</tbody>
    </table></div>
  </section>;
}

export function ProteinCoordinateResults({ experiment, verified, onNavigate, navigationBusy = false }: {
  experiment: ProteinCoordinateExperiment; verified: boolean;
  onNavigate?: (position: number) => void; navigationBusy?: boolean;
}): React.ReactElement {
  const { input, result, record, options } = experiment;
  const [start, setStart] = useState(1), [error, setError] = useState<string | null>(null);
  useEffect(() => { setStart(1); setError(null); }, [record.resultId]);
  const first = Math.max(1, Math.min(result.protein.length, Number.isSafeInteger(start) ? start : 1));
  const rows = result.residues.slice(first - 1, first + 24);
  const filename = 'protein-coordinates-' + result.protein.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) + '-' + record.resultId.slice(0, 12);
  const save = (kind: 'json' | 'input' | 'residues' | 'contacts' | 'surface') => {
    try {
      const text = kind === 'json' ? serializeAnalysisRecord(record) : kind === 'input' ? JSON.stringify(input, null, 2) : exportProteinCoordinateTsv(record, kind);
      download(text, filename + (kind === 'json' ? '.json' : kind === 'input' ? '-input.json' : '-' + kind + '.tsv'),
        kind === 'json' || kind === 'input' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Local mmCIF geometry results">
    <h4>{input.name}: supplied protein coordinates</h4>
    <p>{verified ? 'Fresh replay verified.' : 'Fresh analysis.'} Protein record: {result.protein.id}.
      {' '}{input.source.kind === 'demo' ? 'User-declared teaching coordinates.' : 'User-supplied local coordinates.'}
      {' '}{result.genomicCds ? 'The protein is reconstructed from the retained genomic CDS source.' : 'No current genome, accession or genomic CDS mapping is implied.'}</p>
    <p>Declared source: {input.source.description}. Reference: {input.source.reference ?? 'No citation supplied'}.</p>
    {result.genomicCds && <div>
      <p>Genomic source: {result.genomicCds.name} ({result.genomicCds.accession}); CDS {result.genomicCds.geneId}, {result.genomicCds.geneName}.
        {' '}Translation table {result.genomicCds.geneticCode}; codon_start {result.genomicCds.codonStart}.
        {' '}The complete translated protein agrees with the coordinate protein.</p>
      <p>Retained source: {input.genomicCds!.input.name} ({result.genomicCds.format}). Genomic positions refer to that exact source.
        {' '}“Go to genomic codon” verifies the current genome and selected CDS before navigating; replay alone does not authorize a jump.</p>
      <p>Genomic content identity: <code>{result.genomicCds.contentId}</code>.</p>
    </div>}
    {input.alignment && result.alignment && <p>Attached alignment: {input.alignment.input.name}; explicitly matched target {result.alignment.proteinId}.
      {' '}{result.alignment.rows} rows / {result.alignment.columns} columns. Source: {input.alignment.input.source.description};
      {' '}reference: {input.alignment.input.source.reference ?? 'No citation supplied'}.
      {input.alignment.input.source.kind === 'demo' && ' User-declared teaching alignment.'}</p>}
    <p>Label chain {result.structure.labelAsymId}; author chain {result.structure.authAsymId}; model {result.structure.model};
      {' '}alternate location {result.structure.alternateLocation ?? 'unambiguous atoms only'}.
      {' '}Polymer label position 1 maps to protein position {result.structure.proteinStart}.</p>
    <OverlayStatGrid columns={3}>
      <OverlayStatCard label="Supplied C-alpha residues" value={result.coverage.coordinateResidues + ' / ' + result.protein.length} />
      <OverlayStatCard label="Residues without coordinates" value={result.coverage.unmappedResidues} />
      <OverlayStatCard label="Within-chain contact pairs" value={result.coverage.intrachainContacts} />
    </OverlayStatGrid>
    {result.alignment && <OverlayStatGrid columns={3}>
      <OverlayStatCard label="Residues with alignment entropy" value={result.coverage.entropyResidues + ' / ' + result.protein.length} />
      <OverlayStatCard label="Insufficient alignment observations" value={result.coverage.insufficientAlignmentResidues!} />
      <OverlayStatCard label="Coordinates and entropy available" value={result.coverage.coordinateAndEntropyResidues!} />
    </OverlayStatGrid>}
    {result.alignment && <p>The full ungapped alignment target exactly matches this protein. Canonical amino acids contribute observations;
      gaps and X/B/Z/J are counted separately. Fewer than two observations means unavailable entropy; zero means identical observed residues.
      Diversity and C-alpha geometry are separate descriptive measurements and do not establish a functional site or mutation effect.</p>}
    {result.partners && <section aria-label="Supplied partner chain coverage">
      <h5>Explicit partner chains in the same coordinate frame</h5>
      <p>{options.contactScope === 'assembly' ? 'Query-to-partner C-alpha contacts are included.' : 'Query-chain-only scope: partner contacts were not computed.'}
        {' '}Partners share the original mmCIF file and model. No biological assembly or symmetry copies are generated.</p>
      <div style={{ overflowX: 'auto' }}><table>
        <thead><tr><th>Protein / label chain</th><th>Author chain</th><th>Polymer offset</th><th>Observed / supplied residues</th><th>Alternate / omitted / zero occupancy</th><th>Query contact pairs</th></tr></thead>
        <tbody>{result.partners.map(partner => <tr key={partner.structure.labelAsymId}>
          <td>{partner.protein.id} / {partner.structure.labelAsymId}</td><td>{partner.structure.authAsymId}</td>
          <td>{partner.structure.proteinStart}</td><td>{partner.coordinateResidues} / {partner.protein.length}</td>
          <td>{partner.structure.alternateLocation ?? 'unambiguous'} / {partner.structure.omittedAlternateAtoms} / {partner.structure.zeroOccupancyAtoms}</td>
          <td>{shown(partner.contacts)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>}
    {result.surface && <ProteinSurfaceResults surface={result.surface} />}
    <p>C-alpha cutoff {options.contactCutoffAngstrom} Å; minimum polymer separation {options.minSequenceSeparation} residues.
      {' '}{result.structure.omittedAlternateAtoms} alternate atoms omitted; {result.structure.zeroOccupancyAtoms} zero-occupancy atoms omitted.
      {' '}{result.partners && options.contactScope === 'assembly' ? 'Only the explicit query and selected partners are compared; partner-to-partner pairs and other models are excluded.' : 'Other chains and models are not compared.'}
      {' '}Missing coordinates stay unavailable; zero neighbors means no eligible pair met the cutoff.</p>
    <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
      <button type="button" onClick={() => save('json')}>Export local coordinate experiment JSON</button>
      <button type="button" onClick={() => save('input')}>Export prepared coordinate input JSON</button>
      <button type="button" onClick={() => save('residues')}>Export local coordinate residue TSV</button>
      <button type="button" onClick={() => save('contacts')}>Export local coordinate contact TSV</button>
      {result.surface && <button type="button" onClick={() => save('surface')}>Export solvent-accessible surface TSV</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    <label>First local protein residue <input aria-label="First local protein residue" type="number" min={1} max={result.protein.length}
      value={first} onChange={event => setStart(Number(event.target.value))} /></label>
    <button type="button" disabled={first === 1} onClick={() => setStart(Math.max(1, first - 25))}>Previous local residues</button>
    <button type="button" disabled={first + 24 >= result.protein.length} onClick={() => setStart(Math.min(result.protein.length, first + 25))}>Next local residues</button>
    <p>Showing positions {first}–{Math.min(first + 24, result.protein.length)}. Residue TSV contains the complete supplied protein.
      {' '}Protein and polymer positions are one-based; author numbering and insertion codes remain labels.</p>
    <div style={{ overflowX: 'auto' }}><table>
      <caption>Explicitly mapped local C-alpha coordinates{result.alignment ? ' and supplied alignment evidence' : ''}</caption>
      <thead><tr><th>Protein position</th><th>AA</th><th>Label / author residue</th><th>Coordinate (Å)</th><th>Within-chain neighbors</th>{result.partners && <th>Partner-chain neighbors</th>}<th>Compared residues</th><th>Nearest compared CA (Å)</th>
        {result.alignment && <><th>Alignment column</th><th>Observed / rows</th><th>Gaps / unknowns</th><th>AA counts</th><th>Entropy (bits)</th></>}
        {result.genomicCds && <><th>Coding-strand codon</th><th>Genomic segments (1-based inclusive, transcript order)</th><th>Genome navigation</th></>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.position}>
        <td>{row.position}</td><td>{row.aminoAcid}</td>
        <td>{row.coordinate ? row.coordinate.labelSeqId + ' / ' + row.coordinate.authSeqId + row.coordinate.insertionCode : 'unavailable'}</td>
        <td>{row.coordinate ? [row.coordinate.x, row.coordinate.y, row.coordinate.z].join(', ') : 'unavailable'}</td>
        <td>{shown(row.intrachainNeighbors)}</td>{result.partners && <td>{shown(row.interchainNeighbors)}</td>}
        <td>{shown(row.comparedResidues)}</td><td>{shown(row.nearestNonlocalDistanceAngstrom, 3)}</td>
        {result.alignment && <><td>{row.alignment?.column ?? 'unavailable'}</td>
          <td>{row.alignment ? row.alignment.observed + ' / ' + row.alignment.total : 'unavailable'}</td>
          <td>{row.alignment ? row.alignment.gaps + ' / ' + row.alignment.unknown : 'unavailable'}</td>
          <td>{row.alignment?.counts ? Object.entries(row.alignment.counts).map(([aa, count]) => aa + ':' + count).join(', ') : 'unavailable'}</td>
          <td>{shown(row.alignment?.entropyBits ?? null, 4)}</td></>}
        {result.genomicCds && <><td>{row.genomic?.codon ?? 'unavailable'}</td>
          <td>{row.genomic?.segments.map(segment => `${segment.start + 1}–${segment.end} (${segment.strand})`).join('; ') ?? 'unavailable'}</td>
          <td><button type="button" aria-label={`Go to genomic codon ${row.position}`} disabled={!onNavigate || navigationBusy || !row.genomic}
            onClick={() => onNavigate?.(row.position)}>Go to genomic codon</button></td></>}
      </tr>)}</tbody>
    </table></div>
    <details><summary>{result.partners ? 'Supplied-chain contact pairs' : 'Within-chain contact pairs'} ({result.contacts.length})</summary>
      <p>Showing at most 100 pairs; contact TSV retains all accepted pairs.</p>
      <table><thead><tr>{result.partners && <><th>Kind</th><th>Query / partner protein and label chain</th></>}<th>Protein positions</th><th>Author residue labels</th><th>Distance (Å)</th></tr></thead>
        <tbody>{result.contacts.slice(0, 100).map((row, index) => <tr key={index}>
          {result.partners && <><td>{row.kind}</td><td>{row.query.proteinId} / {row.query.labelAsymId} → {row.partner.proteinId} / {row.partner.labelAsymId}</td></>}
          <td>{row.query.proteinPosition} – {row.partner.proteinPosition}</td>
          <td>{row.query.authSeqId}{row.query.insertionCode} – {row.partner.authSeqId}{row.partner.insertionCode}</td>
          <td>{row.distanceAngstrom.toFixed(3)}</td>
        </tr>)}</tbody></table>
    </details>
    <details><summary>Coordinate method and limitations</summary>
      <p>{record.method.id}, version {record.method.version}. {record.method.implementation}</p>
      <ul>{result.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
      <p>Input identity: {record.inputs[0].sha256}</p><p>Result identity: {record.resultId}</p>
    </details>
  </section>;
}

function ProteinCoordinateWorkbench({ context, repository, phage, selectedGeneId, onNavigateToGenome }: {
  context: object; repository?: ProteinCdsRepository | null; phage: PhageFull | null; selectedGeneId: number | null;
  onNavigateToGenome?: () => void;
}): React.ReactElement {
  const session = useMemo(() => new ProteinEvidenceSession(() => new Worker(new URL('../../workers/protein-evidence.worker.ts', import.meta.url), { type: 'module' })), []);
  const [revision, setRevision] = useState(0);
  const scope = useMemo(() => ({ context, revision }), [context, revision]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const state = snapshot.scope === scope ? snapshot : null;
  const [storageBusy, setStorageBusy] = useState(false);
  const busy = !!state?.busy || storageBusy;
  const [loaded, setLoaded] = useState<{ context: object; input: ProteinCoordinateInput } | null>(null);
  const [cif, setCif] = useState<File | null>(null), [protein, setProtein] = useState<File | null>(null);
  const [proteinSource, setProteinSource] = useState<'file' | 'genomic'>('file');
  const selectedGene = phage?.genes.find(gene => gene.id === selectedGeneId && gene.type === 'CDS');
  const partnerId = useRef(0);
  const [partners, setPartners] = useState<Array<{ id: number; file: File | null; chain: string; start: string; alternate: string }>>([]);
  const [comparePartners, setComparePartners] = useState(true);
  const [alignment, setAlignment] = useState<File | null>(null), [alignmentTarget, setAlignmentTarget] = useState('');
  const [alignmentDescription, setAlignmentDescription] = useState(''), [alignmentCitation, setAlignmentCitation] = useState('');
  const [alignmentDemo, setAlignmentDemo] = useState(false);
  const [chain, setChain] = useState(''), [proteinStart, setProteinStart] = useState('1'), [model, setModel] = useState('1'), [alternate, setAlternate] = useState('');
  const [description, setDescription] = useState(''), [citation, setCitation] = useState(''), [demo, setDemo] = useState(false);
  const [cutoff, setCutoff] = useState('8'), [separation, setSeparation] = useState('3');
  const [surfaceEnabled, setSurfaceEnabled] = useState(false);
  const [probeRadius, setProbeRadius] = useState('1.4'), [surfacePoints, setSurfacePoints] = useState('960');
  const [error, setError] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<{ scope: object; busy: boolean; error: string | null } | null>(null);
  const navigationController = useRef<AbortController | null>(null);
  const liveScope = useRef(scope); liveScope.current = scope;
  const acceptedRef = useRef(state?.coordinateAccepted); acceptedRef.current = state?.coordinateAccepted;
  useEffect(() => () => { navigationController.current?.abort(); }, [scope]);
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { session.setScope(scope); }, [session, scope]);
  useEffect(() => {
    if (snapshot.scope !== scope || !snapshot.coordinates) return;
    setLoaded({ context, input: snapshot.coordinates });
    if (snapshot.coordinateAccepted) {
      setCutoff(String(snapshot.coordinateAccepted.options.contactCutoffAngstrom));
      setSeparation(String(snapshot.coordinateAccepted.options.minSequenceSeparation));
      setComparePartners(snapshot.coordinateAccepted.options.contactScope === 'assembly');
      setSurfaceEnabled(snapshot.coordinateAccepted.options.surface !== undefined);
      setProbeRadius(String(snapshot.coordinateAccepted.options.surface?.probeRadiusAngstrom ?? 1.4));
      setSurfacePoints(String(snapshot.coordinateAccepted.options.surface?.pointsPerAtom ?? 960));
    } else setComparePartners(!!snapshot.coordinates.partners);
  }, [snapshot.scope, snapshot.coordinates, snapshot.coordinateAccepted, scope, context]);
  const current = loaded?.context === context ? loaded.input : null;
  const invalidate = (input: boolean) => { session.cancel(); setRevision(value => value + 1); setError(null); if (input) setLoaded(null); };
  const review = () => {
    if (!cif || (proteinSource === 'file' ? !protein : !repository || !phage || !selectedGene)) return;
    const coordinates = cif, sequence = protein, msa = alignment, target = alignmentTarget.trim();
    const genomic = proteinSource === 'genomic' ? { repository: repository!, phage: phage!, geneId: selectedGene!.id,
      genomes: useLocalGenomes.getState().genomes } : null;
    const capturedPartners = partners.map(partner => ({ ...partner }));
    const mapping = { labelAsymId: chain.trim(), proteinStart: Number(proteinStart), model: Number(model), alternateLocation: alternate.trim() || null };
    const source: ProteinCoordinateInput['source'] = { kind: demo ? 'demo' : 'local', description: description.trim() || coordinates.name, reference: citation.trim() || null };
    const msaSource: ProteinAlignmentInput['source'] = { kind: alignmentDemo ? 'demo' : 'local',
      description: alignmentDescription.trim() || msa?.name || '', reference: alignmentCitation.trim() || null };
    setLoaded(null); setError(null);
    void session.run(scope, async signal => {
      const [content, suppliedFasta, alignedFasta, linked] = await Promise.all([readProteinEvidenceFile(coordinates, 'coordinates'),
        genomic ? Promise.resolve(null) : readProteinEvidenceFile(sequence!, 'protein'),
        msa ? readProteinEvidenceFile(msa, 'alignment') : Promise.resolve(null),
        genomic ? captureProteinGenomicCds(genomic.repository, genomic.phage, genomic.geneId, genomic.genomes, signal) : Promise.resolve(null)]);
      signal.throwIfAborted();
      const fasta = linked ? `>${linked.protein.id} ${linked.protein.description}\n${linked.protein.sequence}\n` : suppliedFasta!;
      const attached = msa && alignedFasta !== null ? { proteinId: target, input: parseProteinAlignmentFasta(alignedFasta, msa.name, msaSource) } : undefined;
      const mappedPartners = await Promise.all(capturedPartners.map(async partner => {
        if (!partner.file) throw new Error('Select a protein FASTA for every partner chain.');
        const partnerFasta = await readProteinEvidenceFile(partner.file, 'protein');
        const prepared = prepareProteinCoordinateInput(content, partnerFasta, coordinates.name, {
          labelAsymId: partner.chain.trim(), proteinStart: Number(partner.start), model: mapping.model,
          alternateLocation: partner.alternate.trim() || null,
        }, source);
        return { protein: prepared.protein, labelAsymId: prepared.structure.labelAsymId,
          proteinStart: prepared.structure.proteinStart, alternateLocation: prepared.structure.alternateLocation };
      }));
      const prepared = prepareProteinCoordinateInput(content, fasta, coordinates.name, mapping, source, attached,
        mappedPartners.length ? mappedPartners : undefined);
      return { kind: 'inspect-coordinates', input: linked
        ? validateProteinCoordinateInput({ ...prepared, genomicCds: linked.source }) : prepared };
    }, { kind: 'reference-file', name: coordinates.name });
  };
  const read = (file: File, replay: boolean) => {
    setError(null);
    void session.run(scope, async () => {
      const content = await readProteinEvidenceFile(file, replay ? 'experiment' : 'coordinates');
      return replay ? { kind: 'replay-coordinates', content } : { kind: 'inspect-coordinates', input: JSON.parse(content.replace(/^\uFEFF/, '')) as ProteinCoordinateInput };
    }, { kind: replay ? 'saved-experiment' : 'reference-file', name: file.name });
  };
  const analyze = () => {
    if (!current) return;
    const distance = Number(cutoff), minimum = Number(separation);
    if (!cutoff.trim() || !Number.isFinite(distance) || distance <= 0 || distance > 30 ||
        !separation.trim() || !Number.isSafeInteger(minimum) || minimum < 1 || minimum > 10000) {
      setError('Choose a cutoff greater than zero and at most 30 Å, and an integer sequence separation from 1 to 10000.'); return;
    }
    const probe = Number(probeRadius), points = Number(surfacePoints);
    if (surfaceEnabled && (!probeRadius.trim() || !Number.isFinite(probe) || probe < 0 || probe > 5 ||
        !surfacePoints.trim() || !Number.isSafeInteger(points) || points < 60 || points > 9600)) {
      setError('Choose a solvent probe radius from 0 to 5 Å and an integer sampling resolution from 60 to 9600 points per atom.'); return;
    }
    setError(null);
    void session.run(scope, { kind: 'analyze-coordinates', input: current,
      options: { contactCutoffAngstrom: distance, minSequenceSeparation: minimum,
        ...(surfaceEnabled ? { surface: { probeRadiusAngstrom: probe, pointsPerAtom: points } } : {}),
        ...(current.partners ? { contactScope: comparePartners ? 'assembly' as const : 'chain' as const } : {}) } }, { kind: 'reference-file', name: current.name });
  };
  const navigate = (position: number) => {
    const accepted = state?.coordinateAccepted;
    if (!accepted?.input.genomicCds || !repository || !phage || !selectedGene) return;
    navigationController.current?.abort();
    const controller = new AbortController(); navigationController.current = controller;
    const owned = () => !controller.signal.aborted && liveScope.current === scope && acceptedRef.current === accepted;
    setNavigation({ scope, busy: true, error: null });
    void captureProteinGenomicCds(repository, phage, selectedGene.id, useLocalGenomes.getState().genomes, controller.signal).then(linked => {
      if (!owned()) return;
      const retained = accepted.input.genomicCds!;
      if (linked.source.contentId !== retained.contentId || linked.source.geneId !== retained.geneId ||
        linked.source.input.text !== retained.input.text || linked.protein.sequence !== accepted.input.protein.sequence) {
        throw new Error('The current genome/CDS differs from this experiment’s retained source. No navigation was applied.');
      }
      const segments = mapCdsResidueRange(linked.reference, position - 1, position), first = segments[0];
      const store = usePhageStore.getState();
      if (!first || segments.reduce((length, segment) => length + segment.end - segment.start, 0) !== 3 ||
        store.currentPhage !== phage || store.selectedGeneId !== selectedGene.id) throw new Error('The selected genome/CDS changed before navigation. Retry using the current source.');
      store.setSelectedGeneId(selectedGene.id); store.setViewMode('dna');
      store.setScrollPosition(first.strand === '+' ? first.start : first.end - 1);
      onNavigateToGenome?.();
    }).catch(cause => {
      if (owned()) setNavigation({ scope, busy: false, error: cause instanceof Error ? cause.message : String(cause) });
    }).finally(() => {
      if (owned()) setNavigation(previous => previous?.scope === scope ? { ...previous, busy: false } : previous);
      if (navigationController.current === controller) navigationController.current = null;
    });
  };
  return <section aria-label="Local mmCIF coordinate workbench">
    <h4>Analyze your own mmCIF protein coordinates</h4>
    <p>Supply a local mmCIF file and either one protein FASTA or the selected genomic CDS. Choose the exact label chain, model and polymer offset before calculating geometry.
      {' '}No receptor, embedding, publication or homolog alignment is required.
      {' '}Optionally map partner proteins in the same mmCIF file to measure query-to-partner proximity and buried surface area, or attach an already aligned protein FASTA to inspect diversity at the query protein positions. Files stay in this browser.</p>
    <fieldset disabled={busy}>
      <legend>Local files and explicit sequence mapping</legend>
      <label>Local mmCIF file <input aria-label="Local mmCIF file" type="file" accept=".cif,.mmcif,text/plain"
        onChange={event => { invalidate(true); setCif(event.currentTarget.files?.[0] ?? null); }} /></label>
      <label>Coordinate protein source <select aria-label="Coordinate protein source" value={proteinSource}
        onChange={event => { invalidate(true); setProteinSource(event.target.value as 'file' | 'genomic'); }}>
        <option value="file">Supplied protein FASTA</option><option value="genomic">Selected genomic CDS</option>
      </select></label>
      {proteinSource === 'file' ? <label>Coordinate protein FASTA <input aria-label="Coordinate protein FASTA" type="file" accept=".fa,.faa,.fasta,.fas,text/plain"
        onChange={event => { invalidate(true); setProtein(event.currentTarget.files?.[0] ?? null); }} /></label>
        : <p>{selectedGene && repository ? `Selected CDS ${selectedGene.id}: ${selectedGene.locusTag || selectedGene.name || selectedGene.product || 'unnamed'} in ${phage!.name}.`
          : 'Select an annotated CDS in a loaded genome before reviewing this mapping.'}
          {' '}Review reads the complete genome and reimports its retained source. Joined/reverse coordinates, phase and translation table are respected;
          incomplete, ambiguous or unsupported translations are unavailable. The genomic source travels with every coordinate export.</p>}
      <label>mmCIF label chain ID <input aria-label="mmCIF label chain ID" value={chain} maxLength={128}
        onChange={event => { invalidate(true); setChain(event.target.value); }} /></label>
      <label>Protein position for polymer label 1 <input aria-label="Protein position for polymer label 1" type="number" min="1" max="20000" value={proteinStart}
        onChange={event => { invalidate(true); setProteinStart(event.target.value); }} /></label>
      <label>mmCIF model number <input aria-label="mmCIF model number" type="number" min="1" max="9999" value={model}
        onChange={event => { invalidate(true); setModel(event.target.value); }} /></label>
      <label>mmCIF alternate location ID <input aria-label="mmCIF alternate location ID" value={alternate} maxLength={16} placeholder="Blank requires unambiguous atoms"
        onChange={event => { invalidate(true); setAlternate(event.target.value); }} /></label>
      <label>Coordinate source description <input aria-label="Coordinate source description" value={description} maxLength={512}
        onChange={event => { invalidate(true); setDescription(event.target.value); }} /></label>
      <label>Coordinate source citation <input aria-label="Coordinate source citation" value={citation} maxLength={512}
        onChange={event => { invalidate(true); setCitation(event.target.value); }} /></label>
      <label><input type="checkbox" checked={demo} onChange={event => { invalidate(true); setDemo(event.target.checked); }} /> Synthetic teaching coordinates</label>
      <fieldset><legend>Optional partner chains in this mmCIF file</legend>
        <p>Each partner needs its own protein FASTA, label chain and polymer offset. All partners use the query's selected model and original coordinate frame.
          No docking, alignment of separate structures or assembly expansion is performed.</p>
        {partners.map((partner, index) => <fieldset key={partner.id}>
          <legend>Partner {index + 1}</legend>
          <label>Partner protein FASTA {index + 1} <input aria-label={'Partner protein FASTA ' + (index + 1)} type="file" accept=".fa,.faa,.fasta,.fas,text/plain"
            onChange={event => { const file = event.currentTarget.files?.[0] ?? null; invalidate(true);
              setPartners(rows => rows.map(row => row.id === partner.id ? { ...row, file } : row)); }} /></label>
          <label>Partner label chain {index + 1} <input aria-label={'Partner label chain ' + (index + 1)} value={partner.chain} maxLength={128}
            onChange={event => { const chain = event.target.value; invalidate(true); setPartners(rows => rows.map(row => row.id === partner.id ? { ...row, chain } : row)); }} /></label>
          <label>Partner protein start {index + 1} <input aria-label={'Partner protein start ' + (index + 1)} type="number" min="1" max="20000" value={partner.start}
            onChange={event => { const start = event.target.value; invalidate(true); setPartners(rows => rows.map(row => row.id === partner.id ? { ...row, start } : row)); }} /></label>
          <label>Partner alternate location {index + 1} <input aria-label={'Partner alternate location ' + (index + 1)} value={partner.alternate} maxLength={16}
            placeholder="Blank requires unambiguous atoms" onChange={event => { const alternate = event.target.value; invalidate(true);
              setPartners(rows => rows.map(row => row.id === partner.id ? { ...row, alternate } : row)); }} /></label>
          <button type="button" onClick={() => { invalidate(true); setPartners(rows => rows.filter(row => row.id !== partner.id)); }}>Remove partner {index + 1}</button>
        </fieldset>)}
        <button type="button" disabled={partners.length >= 8} onClick={() => { const id = ++partnerId.current; invalidate(true);
          setComparePartners(true); setPartners(rows => [...rows, { id, file: null, chain: '', start: '1', alternate: '' }]); }}>Add partner chain</button>
      </fieldset>
      <fieldset><legend>Optional aligned protein evidence</legend>
        <label>Coordinate alignment FASTA <input aria-label="Coordinate alignment FASTA" type="file" accept=".fa,.faa,.fasta,.fas,.afa,.txt,text/plain"
          onChange={event => { invalidate(true); setAlignment(event.currentTarget.files?.[0] ?? null); event.currentTarget.value = ''; }} /></label>
        {alignment && <p>Selected alignment: {alignment.name} <button type="button" onClick={() => { invalidate(true); setAlignment(null); }}>Remove attached alignment</button></p>}
        <label>Coordinate alignment target ID <input aria-label="Coordinate alignment target ID" value={alignmentTarget} maxLength={120}
          onChange={event => { invalidate(true); setAlignmentTarget(event.target.value); }} /></label>
        <label>Coordinate alignment source description <input aria-label="Coordinate alignment source description" value={alignmentDescription} maxLength={512}
          placeholder="Defaults to the alignment filename" onChange={event => { invalidate(true); setAlignmentDescription(event.target.value); }} /></label>
        <label>Coordinate alignment source citation <input aria-label="Coordinate alignment source citation" value={alignmentCitation} maxLength={512}
          onChange={event => { invalidate(true); setAlignmentCitation(event.target.value); }} /></label>
        <label><input type="checkbox" checked={alignmentDemo} onChange={event => { invalidate(true); setAlignmentDemo(event.target.checked); }} /> Synthetic teaching coordinate alignment</label>
        <p>Choose an explicit FASTA record ID whose complete ungapped sequence exactly matches the coordinate protein.
          Partial matches, unknown target residues and matching labels alone cannot establish a mapping. The alignment keeps its own attribution.</p>
      </fieldset>
      <button type="button" disabled={!cif || (proteinSource === 'file' ? !protein : !repository || !selectedGene) || !chain.trim() || !proteinStart.trim() || !model.trim() || !!alignment && !alignmentTarget.trim() ||
        partners.some(partner => !partner.file || !partner.chain.trim() || !partner.start.trim())} onClick={review}>Review local mmCIF mapping</button>
      <p>Use label_asym_id, not the author chain name. The offset maps label_seq_id 1 to the supplied protein position, including unmodeled residues.
        {' '}Only canonical amino acids are supported. Explicit alternate selection includes that conformer and atoms without alternatives.</p>
      <label>Load prepared coordinate input JSON <input aria-label="Load prepared coordinate input JSON" type="file" accept=".json,application/json"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, false); }} /></label>
      <label>Replay local coordinate experiment JSON <input aria-label="Replay local coordinate experiment JSON" type="file" accept=".json,application/json"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, true); }} /></label>
    </fieldset>
    <p>Limits: 4 MiB combined coordinate input including any retained genomic source, 128 KiB per protein FASTA, 20,000 residues and 4,096 selected C-alpha atoms per protein chain; up to eight partners.
      Analysis is bounded to 20 million pair checks and 20,000 contacts; excessive input is rejected rather than truncated.
      An optional MSA is limited to 2 MiB, 256 rows and 1,000,000 cells. Downloads retain the supplied private inputs.</p>
    {current && <p role="status">Validated local mapping: {current.protein.id}, label chain {current.structure.labelAsymId}, model {current.structure.model};
      {' '}label position 1 → protein position {current.structure.proteinStart}.
      {current.alignment && <> Attached alignment {current.alignment.input.name}, exact target {current.alignment.proteinId}.</>}
      {current.partners && <> Explicit partners: {current.partners.map(partner => partner.protein.id + ' / ' + partner.labelAsymId).join(', ')}.</>}
      {' '}{current.genomicCds ? `Genomic CDS ${current.genomicCds.geneId} reconstructed from the retained source ${current.genomicCds.input.name}.`
        : 'This standalone input is independent of the current genome.'}</p>}
    <fieldset disabled={!current || busy}>
      <legend>Local coordinate geometry settings</legend>
      {current?.partners && <label><input type="checkbox" checked={comparePartners}
        onChange={event => { invalidate(false); setComparePartners(event.target.checked); }} /> Include mapped partners in geometry and surface calculations</label>}
      <label>Local CA distance cutoff (Å) <input aria-label="Local CA distance cutoff" type="number" min=".001" max="30" step=".5" value={cutoff}
        onChange={event => { invalidate(false); setCutoff(event.target.value); }} /></label>
      <label>Local minimum sequence separation <input aria-label="Local minimum sequence separation" type="number" min="1" max="10000" value={separation}
        onChange={event => { invalidate(false); setSeparation(event.target.value); }} /></label>
      <label><input aria-label="Calculate solvent-accessible surface area" type="checkbox" checked={surfaceEnabled}
        onChange={event => { invalidate(false); setSurfaceEnabled(event.target.checked); }} /> Calculate solvent-accessible surface area (SASA)</label>
      {surfaceEnabled && <fieldset>
        <legend>Heavy-atom surface sampling</legend>
        <label>Solvent probe radius (Å) <input aria-label="Solvent probe radius" type="number" min="0" max="5" step=".1" value={probeRadius}
          onChange={event => { invalidate(false); setProbeRadius(event.target.value); }} /></label>
        <label>Surface points per atom <input aria-label="Surface points per atom" type="number" min="60" max="9600" step="1" value={surfacePoints}
          onChange={event => { invalidate(false); setSurfacePoints(event.target.value); }} /></label>
        <p>Uses supplied heavy atoms and reports missing atoms. With mapped partners included, the result also measures query-to-partner burial.
          {' '}Contact cutoff and sequence separation apply to C-alpha contacts; surface area uses atomic radii and the solvent probe.</p>
        <p>Limits: 32,768 selected heavy atoms and 16 million atom × sample points. Larger selections may require fewer partners or a lower sampling resolution;
          dense overlapping atoms can reach a separate work limit.</p>
      </fieldset>}
      <button type="button" disabled={!current} onClick={analyze}>Analyze local mmCIF geometry</button>
    </fieldset>
    {state?.busy && <button type="button" onClick={session.cancel}>Cancel local coordinate analysis</button>}
    {state?.phase && <p aria-live="polite">{state.phase}</p>}
    {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
    {navigation?.scope === scope && navigation.busy && <p role="status">Verifying the current genomic source before navigation…{' '}
      <button type="button" onClick={() => { navigationController.current?.abort(); setNavigation({ scope, busy: false, error: 'Genomic navigation cancelled.' }); }}>Cancel genomic navigation</button></p>}
    {navigation?.scope === scope && navigation.error && <p role="alert">{navigation.error}</p>}
    <SavedResearchPanel kind="protein-coordinates" suggestedName={(state?.coordinateAccepted?.input.name ?? 'Protein coordinates') + ' · geometry'}
      capture={state?.coordinateAccepted ? () => serializeAnalysisRecord(state.coordinateAccepted!.record) : null}
      disabled={!!state?.busy} onActivityChange={setStorageBusy}
      restore={(content, signal) => {
        setError(null);
        return replaySavedResearch(signal, {
          run: () => session.run(scope, { kind: 'replay-coordinates', content }, { kind: 'saved-experiment', name: 'Saved local protein coordinates' }),
          cancel: session.cancel, error: () => session.getSnapshot().error,
        });
      }} />
    {state?.coordinateAccepted && <ProteinCoordinateResults experiment={state.coordinateAccepted} verified={state.verified}
      onNavigate={repository && phage && selectedGene ? navigate : undefined} navigationBusy={navigation?.scope === scope && navigation.busy} />}
  </section>;
}

type Settings = { proteinId: string; chain: string; cutoff: string; separation: string; contactScope: 'chain' | 'assembly' };
const defaults: Settings = { proteinId: '', chain: 'auto', cutoff: '8', separation: '3', contactScope: 'assembly' };

export function ProteinEvidencePanel({ repository, phage, selectedGeneId, inputs, onSelectGene, onNavigateToGenome }: {
  repository?: ProteinCdsRepository | null; phage: PhageFull | null; selectedGeneId: number | null;
  inputs: ProteinReferenceInputs | null; onSelectGene: (id: number) => void; onNavigateToGenome?: () => void;
}): React.ReactElement {
  const session = useMemo(() => new ProteinEvidenceSession(() => new Worker(new URL('../../workers/protein-evidence.worker.ts', import.meta.url), { type: 'module' })), []);
  const context = useMemo(() => ({ repository, phage, selectedGeneId }), [repository, phage, selectedGeneId]);
  const [revision, setRevision] = useState(0);
  const scope = useMemo(() => ({ context, revision }), [context, revision]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [settings, setSettings] = useState<Settings>(defaults);
  const [mode, setMode] = useState<'current' | 'loaded'>('current');
  const [loaded, setLoaded] = useState<{ context: object; reference: ProteinReferenceBundle; origin: ProteinEvidenceOrigin } | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { session.setScope(scope); }, [session, scope]);
  const state = snapshot.scope === scope ? snapshot : null;
  const [storageBusy, setStorageBusy] = useState(false);
  const busy = !!state?.busy || storageBusy;
  useEffect(() => {
    if (snapshot.scope !== scope || !snapshot.reference || !snapshot.origin || snapshot.origin.kind === 'current-cds') return;
    setLoaded({ context, reference: snapshot.reference, origin: snapshot.origin }); setMode('loaded');
    if (snapshot.accepted) {
      const options = snapshot.accepted.options;
      setSettings({ proteinId: options.proteinId, chain: options.chainLabelAsymId ?? 'none',
        cutoff: String(options.contactCutoffAngstrom), separation: String(options.minSequenceSeparation), contactScope: options.contactScope });
    } else setSettings(defaults);
  }, [snapshot.scope, snapshot.reference, snapshot.origin, snapshot.accepted, scope, context]);
  const current = inputs?.status === 'ready' ? inputs : null;
  const standalone = loaded?.context === context ? loaded : null;
  const useLoaded = mode === 'loaded' && standalone !== null;
  const reference = useLoaded ? standalone.reference : current?.bundle ?? null;
  const proteinId = useLoaded ? settings.proteinId || reference?.cds.proteinId || '' : current?.bundle.cds.proteinId || '';
  const selectedMatches = current !== null && selectedGeneId === current.gene.id;
  const invalidate = () => { session.cancel(); setRevision(value => value + 1); setInputError(null); };
  const update = (change: Partial<Settings>) => { invalidate(); setSettings(value => ({ ...value, ...change })); };
  const changeMode = (next: 'current' | 'loaded') => { invalidate(); setMode(next); setSettings(defaults); };
  const analyze = () => {
    if (!reference || (!useLoaded && !selectedMatches)) return;
    setInputError(null);
    const cutoff = Number(settings.cutoff), separation = Number(settings.separation);
    if (!settings.cutoff.trim() || !Number.isFinite(cutoff) || cutoff <= 0 || cutoff > 30
      || !settings.separation.trim() || !Number.isSafeInteger(separation) || separation < 1 || separation > 10000) {
      setInputError('Choose a positive cutoff at most 30 Å and an integer sequence separation from 1 to 10000.'); return;
    }
    const options: ProteinStructureOptions = { proteinId, contactCutoffAngstrom: cutoff, minSequenceSeparation: separation,
      contactScope: settings.contactScope, ...(settings.chain === 'auto' ? {} : { chainLabelAsymId: settings.chain === 'none' ? null : settings.chain }) };
    const origin: ProteinEvidenceOrigin = useLoaded
      ? { kind: 'reference-file', name: standalone.origin.kind === 'current-cds' ? standalone.reference.id : standalone.origin.name }
      : { kind: 'current-cds', genomeAccession: current!.bundle.cds.genomeAccession, geneId: current!.gene.id, proteinAccession: current!.protein.accession };
    void session.run(scope, { kind: 'analyze', reference, options }, origin);
  };
  const read = (file: File, kind: 'reference' | 'experiment') => {
    setInputError(null);
    void session.run(scope, async () => ({ kind: kind === 'reference' ? 'inspect' : 'replay',
      content: await readProteinEvidenceFile(file, kind) }), { kind: kind === 'reference' ? 'reference-file' : 'saved-experiment', name: file.name });
  };
  return <section aria-label="Protein evidence workbench">
    <h3>Protein alignment and structural evidence</h3>
    <p>Compute finite-sample amino-acid diversity, observed C-alpha neighborhoods and optional heavy-atom surface areas from exact source-backed inputs. Files stay in this browser.
      {' '}Results report mapped observations and missing coverage; they do not establish affinity, host range or mutation effects.</p>
    <ProteinAlignmentWorkbench context={context} />
    <ProteinCoordinateWorkbench context={context} repository={repository} phage={phage} selectedGeneId={selectedGeneId} onNavigateToGenome={onNavigateToGenome} />
    <ProteinSuperpositionPanel context={context} />
    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
      <label>Load protein reference JSON <input aria-label="Load protein reference JSON" type="file" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, 'reference'); }} /></label>
      <label>Replay protein experiment JSON <input aria-label="Replay protein experiment JSON" type="file" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, 'experiment'); }} /></label>
    </div>
    <label>Protein evidence source <select aria-label="Protein evidence source" value={useLoaded ? 'loaded' : 'current'} disabled={busy}
      onChange={event => changeMode(event.target.value as 'current' | 'loaded')}>
      <option value="current">Mapped CDS in current genome</option>
      <option value="loaded" disabled={!standalone}>Loaded standalone reference</option>
    </select></label>
    {!useLoaded && <p>{current
      ? 'Mapped reference: ' + current.protein.accession + ', CDS ' + current.gene.id + ', genome ' + current.bundle.cds.genomeAccession + '.'
      : inputs?.status === 'unavailable' ? inputs.reason : 'A verified current-genome reference is not available yet. You can load a standalone reference.'}</p>}
    {!useLoaded && current && !selectedMatches && <p>
      Select the mapped CDS before computing current-genome evidence. Selected gene: {selectedGeneId ?? 'none'}.
      {' '}<button type="button" disabled={busy} onClick={() => onSelectGene(current.gene.id)}>Select mapped protein CDS</button>
    </p>}
    {useLoaded && <p>Loaded standalone reference: {standalone.reference.id}. It is independent of the current genome and selected gene.</p>}
    <fieldset disabled={!reference || busy}>
      <legend>Protein evidence settings</legend>
      <label>Protein <select aria-label="Reference protein" value={proteinId} disabled={!useLoaded}
        onChange={event => update({ proteinId: event.target.value, chain: 'auto' })}>
        {reference?.proteins.map(protein => <option key={protein.id} value={protein.id}>{protein.accession} ({protein.sequence.length} residues)</option>)}
      </select></label>
      <label>Mapped chain <select aria-label="Mapped protein chain" value={settings.chain} onChange={event => update({ chain: event.target.value })}>
        <option value="auto">Choose unique mapped chain</option>
        <option value="none">Alignment only (no geometry)</option>
        {reference?.chains.filter(chain => chain.proteinId === proteinId).map(chain => <option key={chain.labelAsymId} value={chain.labelAsymId}>
          {chain.pdbId}: label {chain.labelAsymId}, author {chain.authAsymId}
        </option>)}
      </select></label>
      <label>CA distance cutoff (Å) <input aria-label="CA distance cutoff" type="number" min="0.001" max="30" step="0.5" value={settings.cutoff}
        onChange={event => update({ cutoff: event.target.value })} /></label>
      <label>Minimum within-chain sequence separation <input aria-label="Minimum within-chain sequence separation" type="number" min="1" max="10000" step="1"
        value={settings.separation} onChange={event => update({ separation: event.target.value })} /></label>
      <label>Contact scope <select aria-label="Protein contact scope" value={settings.contactScope} onChange={event => update({ contactScope: event.target.value as 'chain' | 'assembly' })}>
        <option value="assembly">Selected and other supplied assembly chains</option><option value="chain">Selected chain only</option>
      </select></label>
      <button type="button" disabled={!reference || (!useLoaded && !selectedMatches)} onClick={analyze}>
        {useLoaded ? 'Analyze loaded protein reference' : 'Analyze mapped protein CDS'}
      </button>
    </fieldset>
    {state?.busy && <button type="button" onClick={session.cancel}>Cancel protein analysis</button>}
    {state?.phase && <p aria-live="polite">{state.phase}</p>}
    {(inputError || state?.error) && <p role="alert">{inputError || state?.error}</p>}
    <SavedResearchPanel kind="protein-structure" suggestedName={(state?.accepted?.result.protein.accession ?? 'Mapped protein') + ' · residue evidence'}
      capture={state?.accepted ? () => serializeAnalysisRecord(state.accepted!.record) : null}
      disabled={!!state?.busy} onActivityChange={setStorageBusy}
      restore={(content, signal) => {
        setInputError(null);
        return replaySavedResearch(signal, {
          run: () => session.run(scope, { kind: 'replay', content }, { kind: 'saved-experiment', name: 'Saved mapped protein evidence' }),
          cancel: session.cancel, error: () => session.getSnapshot().error,
        });
      }} />
    {state?.accepted && state.origin && <ProteinEvidenceResults experiment={state.accepted} origin={state.origin} verified={state.verified} />}
  </section>;
}
