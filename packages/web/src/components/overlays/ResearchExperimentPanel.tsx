import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ResearchExperimentSession, type ResearchExperimentFormat } from '../../workers/ResearchExperimentSession';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';

/** This workspace opens portable AnalysisRecord JSON without admitting genomes,
 * replaying a command tape, or trusting method-specific display structures.
 */
export function ResearchExperimentPanel({ disabled = false, workflowActions = [] }: {
  disabled?: boolean;
  workflowActions?: Array<{ label: string; disabled: boolean; run: (content: string) => void }>;
}): React.ReactElement {
  const session = useMemo(() => new ResearchExperimentSession(), []);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [selected, setSelected] = useState('');
  const [saveSource, setSaveSource] = useState<'original' | 'verified'>('original');
  const experiment = state.document;
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { setSelected(''); setSaveSource('original'); }, [experiment?.inputSha256]);
  const contentChoices = useMemo(() => experiment ? [
    ...Object.entries(experiment.record.fields).map(([id, field]) => ({ id: 'field:' + id,
      label: 'Result field: ' + id + ' · ' + field.label + ' · ' + field.kind, value: field.value })),
    { id: 'parameters', label: 'Method parameters', value: experiment.record.parameters },
    { id: 'method', label: 'Method and implementation', value: experiment.record.method },
    { id: 'references', label: 'Reference versions and descriptions', value: experiment.record.references },
    { id: 'seed', label: 'Random seed', value: experiment.record.seed },
    ...experiment.record.inputs.map(input => ({ id: 'input:' + input.id,
      label: 'Captured input: ' + input.id + ' · ' + (input.accession ?? input.source), value: input.data })),
  ] : [], [experiment]);
  const choice = contentChoices.find(item => item.id === selected) ?? contentChoices[0];
  const preview = useMemo(() => {
    const content = choice ? JSON.stringify(choice.value, null, 2) : '';
    return { text: content.slice(0, 20000), truncated: content.length > 20000 };
  }, [choice]);
  const locked = disabled || state.busy || libraryBusy;
  const exportRecord = (format: 'original' | ResearchExperimentFormat) => {
    if (!experiment) return;
    const filename = experiment.name.replace(/\.json$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80) || 'experiment';
    void session.export(format).then(content => {
      if (content === null) return;
      const extension = format === 'original' ? 'json' : format;
      downloadString(content, filename + (format === 'original' ? '-original' : '-verified') + '.' + extension,
        extension === 'json' ? 'application/json' : extension === 'tsv' ? 'text/tab-separated-values' : 'text/plain');
    });
  };
  const restore = async (content: string, signal: AbortSignal) => {
    const accepted = await session.openText(content, 'Saved standalone experiment', signal);
    if (signal.aborted) throw new DOMException('Standalone experiment loading cancelled.', 'AbortError');
    if (!accepted) throw new Error(session.getSnapshot().error ?? 'The saved experiment could not be inspected. The previously accepted experiment is unchanged.');
  };
  const capture = experiment ? () => saveSource === 'verified' && experiment.verified
    ? experiment.verified.json : experiment.content : null;
  return <section aria-label="Standalone experiments" style={{ border: '1px solid var(--color-border)', padding: '.75rem',
    display: 'grid', gap: '.5rem', minWidth: 0, overflowWrap: 'anywhere' }}>
    <h4>Open a standalone experiment</h4>
      <p>Open an analysis JSON exported by the terminal, a research panel or an interactive simulation. Inspect its captured inputs and result fields, then explicitly
      recompute it with the same method. The file stays local and the explorer selection and command workflow stay unchanged.</p>
    <label>Open standalone experiment JSON (up to 10 MiB)
      <input type="file" accept=".json,application/json" disabled={locked} onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
        if (file) void session.openFile(file);
      }} /></label>
    {experiment && <div data-testid="standalone-experiment" data-result-id={experiment.record.resultId}>
      <h5>{experiment.name}</h5>
      <p>{experiment.record.method.id} · version {experiment.record.method.version}</p>
      <p data-testid="standalone-verification-state">{experiment.verified
        ? 'Verified by fresh numerical replay of the complete saved record.'
        : 'Original record: integrity checked; numerical results not recomputed.'}</p>
      <p>Evidence labels, references, assumptions and limitations below are supplied claims. A content checksum does not authenticate the source,
        and a successful replay does not establish biological validity.</p>
      <p>Original file SHA-256: <code>{experiment.inputSha256}</code></p>
      <p>Result identity: <code>{experiment.record.resultId}</code></p>
      <AnalysisRecordDetails record={experiment.record} />
      <label>Inspect experiment content <select value={choice?.id ?? ''} disabled={locked} onChange={event => setSelected(event.target.value)}>
        {contentChoices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      <pre data-testid="standalone-experiment-content" style={{ whiteSpace: 'pre-wrap', maxHeight: '24rem', overflow: 'auto' }}>{preview.text}</pre>
      {preview.truncated && <p>Showing the first 20,000 characters. Export the original JSON to inspect the complete captured content.</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
        <button type="button" disabled={locked} onClick={() => { void session.verify(); }}>Verify standalone experiment</button>
        <button type="button" disabled={locked} onClick={() => exportRecord('original')}>Export original experiment JSON</button>
        <button type="button" disabled={locked || !experiment.verified} onClick={() => exportRecord('json')}>Export verified experiment JSON</button>
        {experiment.verified?.formats.includes('tsv') && <button type="button" disabled={locked} onClick={() => exportRecord('tsv')}>Export verified experiment TSV</button>}
        {experiment.verified?.formats.includes('fasta') && <button type="button" disabled={locked} onClick={() => exportRecord('fasta')}>Export verified experiment FASTA</button>}
      </div>
      {workflowActions.length > 0 && <section aria-label="Use captured experiment in workflow">
        <h5>Compose this experiment with other analyses</h5>
        <p>Add the exact original file as a workflow step. Running the step recomputes its supported method and checks the complete
          saved result. Sequence analyses, measured assays, protein evidence and host models can share one ordered workflow.
          Each experiment uses its own embedded inputs; the explorer selection does not supply or replace them.
          The complete plan or recording must fit 10 MiB, including every embedded file.</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
          {workflowActions.map(action => <button type="button" key={action.label}
            disabled={locked || action.disabled} onClick={() => action.run(experiment.content)}>{action.label}</button>)}
        </div>
      </section>}
      {experiment.verified && <p>Available projections for this method: {experiment.verified.formats.map(format => format.toUpperCase()).join(', ')}.
        TSV and FASTA exports rerun the shared method and verify the complete record before preparing the projection.</p>}
    </div>}
    {state.busy && <button type="button" onClick={session.cancel}>Cancel standalone experiment operation</button>}
    <p role="status" aria-live="polite">{state.phase ?? state.notice}</p>
    {state.error && <p role="alert">{state.error}</p>}
    {experiment && <label>Snapshot content <select value={saveSource} disabled={locked} onChange={event => setSaveSource(event.target.value as 'original' | 'verified')}>
      <option value="original">Original experiment JSON</option>
      <option value="verified" disabled={!experiment.verified}>Verified experiment JSON</option>
    </select></label>}
    <SavedResearchPanel kind="experiment" suggestedName={experiment?.name ?? 'Standalone experiment'} capture={capture}
      restore={restore} disabled={disabled || state.busy} onActivityChange={setLibraryBusy} />
  </section>;
}
