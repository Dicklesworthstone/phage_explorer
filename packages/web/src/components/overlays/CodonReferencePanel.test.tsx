import React, { act, createContext } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { importLocalGenomes } from '../../../../core/src/genome-import';
import { createCodonReferenceCorpus } from '../../../../core/src/analysis/codon-reference-corpus';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { executeCodonReferenceRequest, type CodonReferenceRequest, type CodonReferenceResponse } from '../../workers/codon-reference.worker';
import { useLocalGenomes } from '../../db/local-genomes';
import { CodonReferencePanel } from './CodonReferencePanel';
import { TrnaReferencePanel } from './TrnaReferencePanel';
import { getGeneticCode } from '../../../../core/src/codons';

type Props = Record<string, unknown>;
const noop = () => {};
// Mount real React controls and effects without pretending to test browser layout.
class Host {
  children: Host[] = []; parent: Host | null = null;
  constructor(public type: string, public props: Props = {}, public text = '') {}
  append(child: Host) { child.parent?.remove(child); child.parent = this; this.children.push(child); }
  remove(child: Host) { this.children = this.children.filter(item => item !== child); child.parent = null; }
  insert(child: Host, before: Host) { this.append(child); this.children.pop(); this.children.splice(this.children.indexOf(before), 0, child); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  all(): Host[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
type Config = createReconciler.HostConfig<string, Props, Host, Host, Host,
  never, never, never, never, Host, object, never, ReturnType<typeof setTimeout>, -1,
  null, null, null, never, never, never>;
let priority = NoEventPriority;
const context = {};
const hostConfig: Config = {
  supportsMutation: true, supportsPersistence: false, supportsHydration: false,
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-codon-reference-controls', extraDevToolsConfig: null,
  bindToConsole: () => noop, createInstance: (type, props) => new Host(type, props), createTextInstance: text => new Host('#text', {}, text),
  appendInitialChild: (parent, child) => parent.append(child), appendChild: (parent, child) => parent.append(child),
  appendChildToContainer: (parent, child) => parent.append(child), insertBefore: (parent, child, before) => parent.insert(child, before),
  insertInContainerBefore: (parent, child, before) => parent.insert(child, before),
  removeChild: (parent, child) => parent.remove(child), removeChildFromContainer: (parent, child) => parent.remove(child),
  clearContainer: parent => { parent.children = []; }, resetTextContent: node => { node.text = ''; },
  commitTextUpdate: (node, _old, text) => { node.text = text; }, commitUpdate: (node, _type, _old, props) => { node.props = props; },
  finalizeInitialChildren: () => false, shouldSetTextContent: () => false,
  getRootHostContext: () => context, getChildHostContext: () => context, getPublicInstance: node => node,
  prepareForCommit: () => null, resetAfterCommit: noop, preparePortalMount: noop,
  scheduleTimeout: setTimeout, cancelTimeout: clearTimeout, noTimeout: -1, supportsMicrotasks: true, scheduleMicrotask: queueMicrotask,
  getInstanceFromNode: () => null, beforeActiveInstanceBlur: noop, afterActiveInstanceBlur: noop,
  prepareScopeUpdate: noop, getInstanceFromScope: () => null, detachDeletedInstance: noop,
  NotPendingTransition: null, HostTransitionContext: createContext(null), resetFormInstance: noop,
  setCurrentUpdatePriority: value => { priority = value; }, getCurrentUpdatePriority: () => priority,
  resolveUpdatePriority: () => priority === NoEventPriority ? DefaultEventPriority : priority,
  requestPostPaintCallback: noop, shouldAttemptEagerTransition: () => false, trackSchedulerEvent: noop,
  resolveEventType: () => null, resolveEventTimeStamp: () => performance.now(),
  maySuspendCommit: () => false, maySuspendCommitOnUpdate: () => false, maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true, startSuspendingCommit: () => null, suspendInstance: noop,
  suspendOnActiveViewTransition: noop, waitForCommitToBeReady: () => null, getSuspendedCommitReason: () => null,
};
const renderer = createReconciler(hostConfig);
let container: Host, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[];
let held: Array<() => Promise<void>>, hold: boolean, downloads: Array<{ name: string; blob: Blob }>;
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
class ComputationWorker {
  onmessage: ((event: MessageEvent<CodonReferenceResponse>) => void) | null = null;
  onerror = null; onmessageerror = null;
  terminate() {}
  postMessage(request: CodonReferenceRequest) {
    const callback = this.onmessage, captured = structuredClone(request);
    const compute = async () => {
      try { callback?.({ data: { type: 'result', experiment: await executeCodonReferenceRequest(captured) } } as MessageEvent<CodonReferenceResponse>); }
      catch (cause) { callback?.({ data: { type: 'error', message: cause instanceof Error ? cause.message : String(cause) } } as MessageEvent<CodonReferenceResponse>); }
    };
    if (hold && (request.type === 'analyze-pairs' || request.type === 'analyze-trna')) held.push(compute); else void compute();
  }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(done => setTimeout(done, 10)); });
  if (errors.length) throw errors[0];
}
async function until(test: () => boolean) {
  for (let attempt = 0; attempt < 150 && !test(); attempt++) await settle();
  expect(test()).toBe(true);
}
function find(predicate: (node: Host) => boolean) {
  const node = container.all().find(predicate); if (!node) throw new Error('Missing control: ' + container.textContent.slice(-1200)); return node;
}
function control(label: string, type: string) {
  const owner = find(node => node.type === 'label' && node.textContent.startsWith(label));
  return owner.all().find(node => node.type === type)!;
}
function invoke(node: Host, event: string, value: unknown = {}) {
  for (let current: Host | null = node; current; current = current.parent) if (current.props.disabled) throw new Error('Control is disabled');
  const handler = node.props[event]; if (typeof handler !== 'function') throw new Error('Missing handler'); handler(value);
}
const button = (text: string) => find(node => node.type === 'button' && node.textContent === text);
const click = (text: string) => settle(() => invoke(button(text), 'onClick'));
const measure = (value: string) => settle(() => invoke(control('Reference-analysis measure', 'select'), 'onChange', { target: { value } }));
const load = (label: string, content: string) => settle(() => invoke(control(label, 'input'), 'onChange',
  { currentTarget: { files: [new File([content], 'saved.json', { type: 'application/json' })], value: 'saved.json' } }));
const source = { name: 'pairs.gb', text: 'LOCUS       PAIRS 15 bp DNA linear\nACCESSION   PAIRS\nFEATURES             Location/Qualifiers\n'
  + '     CDS             1..15\nORIGIN\n        1 atgaaaaaaaagtaa\n//\n' };
async function setup() {
  const imported = await importLocalGenomes(source);
  useLocalGenomes.setState({ genomes: imported.genomes });
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<CodonReferencePanel />, root!, null); renderer.flushSyncWork(); });
  const corpus = await createCodonReferenceCorpus(source, { name: 'Observed pairs', organism: 'Synthetic control',
    citation: 'Hand-counted source', version: '1', geneticCode: 1 });
  await load('Codon reference JSON file', '\uFEFF' + serializeAnalysisRecord(corpus.record));
  await until(() => container.textContent.includes('Loaded source-backed reference for the next analysis'));
  await measure('pairs');
}
const trnaSource = { name: 'trna-query.gb', text: 'LOCUS       TRNA_QUERY 12 bp DNA linear\nACCESSION   TRNA_QUERY\nFEATURES             Location/Qualifiers\n'
  + '     CDS             1..12\n                     /transl_table=11\nORIGIN\n        1 atgaaaaagtaa\n//\n' };
function trnaReference() {
  const codons = Object.fromEntries(Object.entries(getGeneticCode(11).codons).filter(([, aa]) => aa !== '*' && aa !== 'M')
    .map(([codon]) => [codon, [] as Array<{ trnaId: string; efficiency: number }> ]));
  codons.AAA = [{ trnaId: 'lys-UUU', efficiency: 1 }];
  codons.AAG = [{ trnaId: 'lys-UUU', efficiency: 0.25 }, { trnaId: 'lys-CUU', efficiency: 0.5 }];
  return { format: 'phage-explorer-trna-reference', version: 1, name: 'Explicit synthetic decoding control', organism: 'Synthetic', geneticCode: 11,
    source: { citation: 'Synthetic numerical control, not a biological reference', version: '1', units: 'gene-copies', copyNumberDefinition: 'Literal synthetic copies' },
    isoacceptors: [{ id: 'lys-UUU', anticodon: 'UUU', aminoAcid: 'K', geneCopies: 4 }, { id: 'lys-CUU', anticodon: 'CUU', aminoAcid: 'K', geneCopies: 2 }],
    decoding: { citation: 'Explicit synthetic coefficients', version: '1', codons }, zeroWeightPolicy: 'unavailable' };
}
async function setupTrna() {
  const imported = await importLocalGenomes(trnaSource);
  useLocalGenomes.setState({ genomes: imported.genomes });
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<TrnaReferencePanel />, root!, null); renderer.flushSyncWork(); });
  await load('tRNA reference JSON file', JSON.stringify(trnaReference()));
  await until(() => button('Analyze against tRNA reference').props.disabled === false);
}

describe('mounted reference codon-pair workflow', () => {
  beforeEach(() => {
    errors = []; held = []; hold = false; downloads = []; container = new Host('root');
    replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
    replace(globalThis, 'BroadcastChannel', undefined);
    replace(globalThis, 'Worker', ComputationWorker);
    const blobs = new Map<string, Blob>();
    replace(URL, 'createObjectURL', (blob: Blob) => { const id = 'blob:codon-' + blobs.size; blobs.set(id, blob); return id; });
    replace(URL, 'revokeObjectURL', noop);
    replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => ({ href: '', download: '', remove: noop,
      click(this: { href: string; download: string }) { downloads.push({ name: this.download, blob: blobs.get(this.href)! }); } }) });
  });
  afterEach(async () => {
    if (root) await settle(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    root = undefined; useLocalGenomes.setState({ genomes: [], requestedId: null });
    for (const item of originals.reverse()) {
      if (item.descriptor) Object.defineProperty(item.owner, item.key, item.descriptor); else Reflect.deleteProperty(item.owner, item.key);
    }
    originals.length = 0;
  });

  it('computes actual pair evidence, exports JSON and TSV, and reopens the complete saved experiment', async () => {
    await setup(); await click('Analyze codon pairs against source corpus');
    await until(() => container.textContent.includes('Pooled CPB:'));
    expect(container.textContent).toContain('Fully scored CDS: 1/1; pairs in those CDS: 3');
    await click('Export reference experiment'); await click('Export complete codon-pair evidence TSV');
    const content = await downloads[0].blob.text(), record = JSON.parse(content);
    expect(record.method.id).toBe('reference-codon-pair-adaptation');
    expect(await downloads[1].blob.text()).toContain('AAAAAG\tKK\t1\t');
    await measure('cai'); expect(container.textContent).not.toContain('Pooled CPB:');
    await load('Reopen and verify reference experiment', '\uFEFF' + content);
    await until(() => container.textContent.includes('Verified saved codon-pair experiment'));
    await click('Export reference experiment');
    expect(await downloads[2].blob.text()).toBe(content);
  });

  it('keeps pair analysis disabled when only marginal counts are supplied', async () => {
    await setup(); await click('Clear source-backed reference');
    await load('Codon reference JSON file', JSON.stringify({ format: 'phage-explorer-codon-reference', version: 1,
      name: 'Marginal counts', organism: 'Synthetic', geneticCode: 1, source: { citation: 'No order retained', version: '1' }, counts: { AAA: 2, AAG: 1 } }));
    await until(() => container.textContent.includes('Marginal counts'));
    expect(button('Analyze codon pairs against source corpus').props.disabled).toBe(true);
    expect(container.textContent).toContain('single-codon counts do not preserve adjacency');
  });

  it('rejects late completions after cancellation, genome removal and unmount', async () => {
    await setup(); hold = true;
    await click('Analyze codon pairs against source corpus'); expect(held.length).toBe(1);
    await click('Cancel reference analysis');
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.textContent).not.toContain('Pooled CPB:');
    await click('Analyze codon pairs against source corpus'); expect(held.length).toBe(1);
    await settle(() => useLocalGenomes.setState({ genomes: [] }));
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.textContent).not.toContain('Pooled CPB:');
    const imported = await importLocalGenomes(source);
    await settle(() => useLocalGenomes.setState({ genomes: imported.genomes }));
    await until(() => control('Reference-analysis genome', 'select').props.value !== '');
    await click('Analyze codon pairs against source corpus');
    await settle(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.children.length).toBe(0); expect(errors.length).toBe(0);
  });

  it('runs the supplied tRNA workflow, exports full evidence and reopens the saved calculation', async () => {
    await setupTrna(); await click('Analyze against tRNA reference');
    await until(() => container.textContent.includes('Pooled tAI:'));
    expect(container.textContent).toContain('Pooled tAI: 0.707107');
    expect(container.textContent).toContain('Fully scored CDS: 1/1; eligible codons in those CDS: 2');
    await click('Export tRNA experiment'); await click('Export complete tRNA evidence TSV');
    const content = await downloads[0].blob.text();
    expect(JSON.parse(content).method.id).toBe('reference-trna-adaptation');
    expect(await downloads[1].blob.text()).toContain('AAA');
    await load('Reopen and verify tRNA experiment', '\uFEFF' + content);
    await until(() => container.textContent.includes('Verified saved tRNA experiment'));
    await click('Export tRNA experiment');
    expect(await downloads[2].blob.text()).toBe(content);
  });

  it('shows missing global tRNA reference coverage as unavailable and retains its evidence', async () => {
    await setupTrna();
    const reference = trnaReference(); delete reference.decoding.codons.GGC;
    await load('tRNA reference JSON file', JSON.stringify(reference));
    await click('Analyze against tRNA reference');
    await until(() => container.textContent.includes('Pooled tAI:'));
    expect(container.textContent).toContain('Pooled tAI: Unavailable');
    expect(container.textContent).toContain('Incomplete 60-codon reference coverage');
    expect(container.textContent).toContain('Fully scored CDS: 0/1');
    await click('Export tRNA experiment');
    expect(JSON.parse(await downloads[0].blob.text()).method.id).toBe('reference-trna-adaptation');
  });

  it('discards tRNA results after cancellation, removed input and unmount', async () => {
    await setupTrna(); hold = true;
    await click('Analyze against tRNA reference'); expect(held.length).toBe(1);
    await click('Cancel tRNA analysis');
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.textContent).not.toContain('Pooled tAI:');
    await click('Analyze against tRNA reference');
    await settle(() => useLocalGenomes.setState({ genomes: [] }));
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.textContent).not.toContain('Pooled tAI:');
    const imported = await importLocalGenomes(trnaSource);
    await settle(() => useLocalGenomes.setState({ genomes: imported.genomes }));
    await until(() => control('tRNA-analysis genome', 'select').props.value !== '');
    await click('Analyze against tRNA reference');
    await settle(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    await act(async () => { await held.shift()!(); }); await settle();
    expect(container.children.length).toBe(0); expect(errors.length).toBe(0);
  });
});
