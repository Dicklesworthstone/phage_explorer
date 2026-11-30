import React, { useEffect, useId, useState } from 'react';
import { resolveHostAnnotationOptions, HOST_ANNOTATION_LIMITS, type HostAnnotationChoice } from '../../../../core/src/analysis/host-annotation-mapping';
import { type HostMetabolismSession, type HostMetabolismWork } from '../../workers/HostMetabolismSession';

/** Annotation candidates nominate reactions; every modeled capacity effect remains a user hypothesis. */
export function HostAnnotationPanel({ accepted, session, busy }: {
  accepted: HostMetabolismWork; session: HostMetabolismSession; busy: boolean;
}): React.ReactElement {
  const id = useId(), annotation = accepted.annotation;
  const [file, setFile] = useState<File | null>(null), [reference, setReference] = useState(''), [license, setLicense] = useState('');
  const [choices, setChoices] = useState<HostAnnotationChoice[]>([]), [mappingId, setMappingId] = useState('');
  const [lower, setLower] = useState(''), [upper, setUpper] = useState(''), [assumption, setAssumption] = useState('');
  const [variability, setVariability] = useState<string[]>([]), [loss, setLoss] = useState('0'), [parsimonious, setParsimonious] = useState(false);
  const [error, setError] = useState<string | null>(null), [page, setPage] = useState(0);
  useEffect(() => {
    setChoices(annotation?.options.choices ?? []); setVariability(annotation?.options.variability ?? []);
    setLoss(String(annotation?.options.objectiveLoss ?? 0)); setParsimonious(annotation?.options.parsimonious === true);
    setMappingId(annotation?.report.rows.find(row => row.status === 'candidate')?.id ?? ''); setError(null); setPage(0);
    if (annotation) { setReference(annotation.input.source.reference); setLicense(annotation.input.source.license); }
  }, [annotation]);
  const selected = annotation?.report.rows.find(row => row.id === mappingId), reactionId = selected?.candidates[0]?.reactionId;
  useEffect(() => {
    const reaction = accepted.network.reactions.find(row => row.id === reactionId), medium = accepted.input.medium.bounds.find(row => row.reactionId === reactionId);
    setLower(reaction ? String(medium?.lowerBound ?? reaction.lowerBound) : '');
    setUpper(reaction ? String(medium?.upperBound ?? reaction.upperBound) : '');
    setAssumption('');
  }, [accepted, reactionId, mappingId]);
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const report = annotation?.report, available = report?.rows.filter(row => row.status === 'candidate') ?? [];
  const currentPage = Math.min(page, Math.max(0, Math.ceil((report?.rows.length ?? 0) / 40) - 1));
  const draftChanged = annotation && (JSON.stringify(choices) !== JSON.stringify(annotation.options.choices)
    || JSON.stringify(variability) !== JSON.stringify(annotation.options.variability)
    || loss !== String(annotation.options.objectiveLoss) || parsimonious !== (annotation.options.parsimonious === true));
  return <section aria-label="GenBank reaction mapping" style={{ display: 'grid', gap: '.75rem', overflowWrap: 'anywhere' }}>
    <h4>Map supplied CDS annotations to host reactions</h4>
    <p>Import GenBank and inspect exact complete EC matches in this model. Gene names and incomplete EC identifiers are not used.
      A match is a candidate association; you must supply any capacity change as an explicit hypothesis. No host or enzyme activity is inferred.</p>
    <form onSubmit={event => {
      event.preventDefault(); setError(null);
      if (!file) { setError('Choose original GenBank annotation records.'); return; }
      if (file.size > HOST_ANNOTATION_LIMITS.bytes) { setError('Annotation GenBank exceeds 2 MiB.'); return; }
      const input = accepted.input, source = { reference, license }, filename = file.name;
      void session.run(file.arrayBuffer().then(bytes => ({ kind: 'map-annotations' as const, input,
        annotations: { format: 'phage-explorer-host-annotations' as const, version: 1 as const, source,
          genbank: { name: filename, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } } })));
    }}><fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}><legend>Original functional annotations</legend>
      <label htmlFor={`${id}-file`}>Functional annotation GenBank file</label>
      <input id={`${id}-file`} type="file" accept=".gb,.gbk,.genbank,text/plain" onChange={event => setFile(event.currentTarget.files?.[0] ?? null)} />
      <label htmlFor={`${id}-reference`}>Functional annotation source reference</label><input id={`${id}-reference`} required value={reference} onChange={event => setReference(event.target.value)} />
      <label htmlFor={`${id}-license`}>Functional annotation license or permissions</label><input id={`${id}-license`} required value={license} onChange={event => setLicense(event.target.value)} />
      <p>Up to 24 GenBank DNA records, 1 million bases and 2,000 CDS features in 2 MiB. Original text and all qualifier values remain local and travel with exported experiments.</p>
      <button type="submit">Find exact annotation candidates</button>
    </fieldset></form>
    {error && <p role="alert">{error}</p>}
    {report && annotation && <>
      <p data-testid="host-annotation-coverage">{available.length} of {report.rows.length} distinct CDS locations have one selectable candidate.
        {' '}{report.model.annotatedReactions} of {report.model.totalReactions} host reactions contain complete EC identifiers.
        {' '}{report.duplicateCds} duplicate CDS features and {report.duplicateRecords} duplicate records were collapsed.</p>
      <p>Source: {report.source.reference}. License/permissions: {report.source.license}.</p>
      <details><summary>Exact model and genome identities</summary><p>Host model: {report.model.id} ({report.model.accession}, {report.model.version}) · SHA-256 {report.model.sha256}</p>
        {report.genomes.map(genome => <div key={genome.contentId}><p>{genome.accession} · annotation content {genome.contentId} · sequence SHA-256 {genome.sequenceSha256}</p>
          {genome.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>)}</details>
      <table aria-label="GenBank reaction candidates"><thead><tr><th>CDS</th><th>EC annotations</th><th>Model reactions</th><th>Coverage and evidence</th></tr></thead>
        <tbody>{report.rows.slice(currentPage * 40, currentPage * 40 + 40).map(row => <tr key={row.id}>
          <td>{row.accession} / {row.locusTag ?? 'No unique locus tag'}<br />{row.features.map(feature => feature.location).join('; ')}</td>
          <td>{[...row.ecNumbers, ...row.unrecognizedEcValues].join(', ') || 'Absent'}</td>
          <td>{row.candidates.map(candidate => `${candidate.reactionId} — ${candidate.name}`).join('; ') || 'No exact match'}</td>
          <td>{row.status === 'candidate' ? 'Selectable candidate; capacity unknown' : row.status}<br />{row.reasons.join(' ')}
            <details><summary>Original CDS qualifiers</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(row.features, null, 2)}</pre></details></td>
        </tr>)}</tbody></table>
      {report.rows.length > 40 && <div><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous CDS page</button>
        {' '}Page {currentPage + 1} of {Math.ceil(report.rows.length / 40)}{' '}
        <button type="button" disabled={(currentPage + 1) * 40 >= report.rows.length} onClick={() => setPage(currentPage + 1)}>Next CDS page</button></div>}
      {!available.length && <p>No supported unique mapping is available in these inputs. Missing matches are missing evidence, not absent biological activity.</p>}
      {!!available.length && <form onSubmit={event => {
        event.preventDefault();
        try {
          if (!selected || selected.status !== 'candidate' || !reactionId || lower.trim() === '' || upper.trim() === '') throw new Error('Choose a supported candidate and both signed bounds.');
          const next = resolveHostAnnotationOptions({ choices: [...choices, { mappingId, reactionId, lowerBound: Number(lower), upperBound: Number(upper), assumption }], variability, objectiveLoss: Number(loss), parsimonious });
          setChoices(next.choices); setError(null);
        } catch (cause) { fail(cause); }
      }}><fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}><legend>Annotation-backed capacity hypothesis</legend>
        <label htmlFor={`${id}-candidate`}>Supported CDS reaction candidate</label><select id={`${id}-candidate`} value={mappingId} onChange={event => setMappingId(event.target.value)}>
          {available.map(row => <option key={row.id} value={row.id}>{row.accession}/{row.locusTag} → {row.candidates[0].reactionId} (EC {row.ecNumbers[0]})</option>)}</select>
        <label htmlFor={`${id}-lower`}>Annotation scenario lower bound</label><input id={`${id}-lower`} type="number" step="any" required value={lower} onChange={event => setLower(event.target.value)} />
        <label htmlFor={`${id}-upper`}>Annotation scenario upper bound</label><input id={`${id}-upper`} type="number" step="any" required value={upper} onChange={event => setUpper(event.target.value)} />
        <label htmlFor={`${id}-hypothesis`}>Annotation capacity hypothesis</label><input id={`${id}-hypothesis`} required value={assumption} onChange={event => setAssumption(event.target.value)} />
        <p>Both bounds are absolute signed values in {accepted.input.source.fluxUnits}. The starting values are the accepted model/medium bounds. EC agreement supplies no kinetic magnitude.</p>
        <button type="submit">Add annotation hypothesis</button>
      </fieldset></form>}
      <table aria-label="Draft annotation hypotheses"><thead><tr><th>Reaction</th><th>Signed bounds</th><th>Hypothesis</th><th>Action</th></tr></thead>
        <tbody>{choices.map(choice => <tr key={choice.mappingId}><td>{choice.reactionId}</td><td>{choice.lowerBound} … {choice.upperBound}</td><td>{choice.assumption}</td>
          <td><button type="button" disabled={busy} onClick={() => setChoices(choices.filter(row => row.mappingId !== choice.mappingId))}>Remove annotation {choice.reactionId}</button></td></tr>)}</tbody></table>
      <form onSubmit={event => {
        event.preventDefault(); setError(null);
        void session.run({ kind: 'annotation-scenario', input: accepted.input, annotations: annotation.input,
          options: { choices, variability, objectiveLoss: Number(loss), parsimonious } });
      }}><fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}><legend>Compute source-bound annotation scenario</legend>
        <label htmlFor={`${id}-variability`}>Annotation scenario flux-range reactions</label><select id={`${id}-variability`} multiple value={variability} onChange={event => setVariability(Array.from(event.target.selectedOptions, option => option.value))}>
          {accepted.network.reactions.map(reaction => <option key={reaction.id} value={reaction.id}>{reaction.id}</option>)}</select>
        <label htmlFor={`${id}-loss`}>Annotation scenario allowed objective loss</label><input id={`${id}-loss`} type="number" step="any" min={0} max={1000000} required value={loss} onChange={event => setLoss(event.target.value)} />
        <label><input type="checkbox" checked={parsimonious} onChange={event => setParsimonious(event.target.checked)} /> Compute minimum-total-flux annotation scenario (pFBA)</label>
        <p>Hypotheses apply simultaneously, once per reaction. Flux ranges use the allowed objective loss; pFBA preserves the primary optimum within reported numerical slack.</p>
        {draftChanged && <p>Draft hypotheses are not applied. Displayed results and exports retain the last accepted experiment.</p>}
        <button type="submit" disabled={!choices.length}>Run annotation-backed host scenario</button>
      </fieldset></form>
      <button type="button" disabled={busy} onClick={() => { void session.run({ kind: 'import', content: JSON.stringify(accepted.input) }); }}>Return to manual host scenarios</button>
    </>}
  </section>;
}
