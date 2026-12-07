import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { replayAlignmentDiversityExperiment, exportAlignmentDiversityTsv, exportAlignmentDiversitySpectrumTsv, exportAlignmentDiversitySitesTsv } from '../../../../core/src/analysis/alignment-diversity';
import { AlignmentDiversityPanel } from './AlignmentDiversityPanel';
import type { AlignmentDiversityRequest } from '../../workers/AlignmentDiversitySession';

type Props = Record<string, unknown>;
const noop = () => {};
// Actual production controls, hooks and worker. This host does not claim to
// exercise browser layout, focus geometry or physical download behavior.
class Host {
  children: Host[] = []; parent: Host | null = null;
  constructor(public type: string, public props: Props = {}, public text = '') {}
  append(child: Host) { child.parent?.remove(child); child.parent = this; this.children.push(child); }
  remove(child: Host) { this.children = this.children.filter(node => node !== child); child.parent = null; }
  insert(child: Host, before: Host) { this.append(child); this.children.pop(); this.children.splice(this.children.indexOf(before), 0, child); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  all(): Host[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
type Config = createReconciler.HostConfig<string, Props, Host, Host, Host,
  never, never, never, never, Host, object, never, ReturnType<typeof setTimeout>, -1, null, null, null, never, never, never>;
let priority = NoEventPriority;
const context = {};
const config: Config = {
  supportsMutation: true, supportsPersistence: false, supportsHydration: false,
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-diversity-controls', extraDevToolsConfig: null,
  bindToConsole: () => noop, createInstance: (type, props) => new Host(type, props), createTextInstance: text => new Host('#text', {}, text),
  appendInitialChild: (parent, child) => parent.append(child), appendChild: (parent, child) => parent.append(child),
  appendChildToContainer: (parent, child) => parent.append(child), insertBefore: (parent, child, before) => parent.insert(child, before),
  insertInContainerBefore: (parent, child, before) => parent.insert(child, before),
  removeChild: (parent, child) => parent.remove(child), removeChildFromContainer: (parent, child) => parent.remove(child),
  clearContainer: parent => { parent.children = []; }, resetTextContent: node => { node.text = ''; },
  commitTextUpdate: (node, _old, value) => { node.text = value; }, commitUpdate: (node, _type, _old, props) => { node.props = props; },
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
const renderer = createReconciler(config), RealWorker = globalThis.Worker;
let container: Host, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[];
let downloads: Array<{ name: string; blob: Blob }>, held: Array<() => void>, hold: boolean;
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
class OwnedWorker {
  private worker: Worker;
  private kind = '';
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  constructor(url: string | URL, options?: WorkerOptions) {
    this.worker = new RealWorker(url, options);
    this.worker.onmessage = event => {
      const deliver = this.onmessage;
      if (hold && this.kind === 'analyze' && event.data.kind === 'result') held.push(() => deliver?.(event));
      else deliver?.(event);
    };
    this.worker.onerror = event => this.onerror?.(event);
    this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: AlignmentDiversityRequest) { this.kind = request.kind; this.worker.postMessage(request); }
  terminate() { this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Missing diversity result: ' + container.textContent.slice(-1500)); await settle(); }
}
function find(predicate: (node: Host) => boolean): Host {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Missing diversity control'); return node;
}
function control(label: string, type: string): Host {
  return find(node => node.type === 'label' && node.textContent.startsWith(label)).all().find(node => node.type === type)!;
}
function invoke(node: Host, event: string, value: unknown = {}) {
  for (let current: Host | null = node; current; current = current.parent) assert(!current.props.disabled, 'Disabled control');
  const handler = node.props[event]; assert.equal(typeof handler, 'function'); (handler as (value: unknown) => void)(value);
}
const change = (label: string, type: string, value: unknown) => settle(() => invoke(control(label, type), 'onChange', { target: { value } }));
const check = (label: string) => settle(() => invoke(control(label, 'input'), 'onChange', { target: { checked: true } }));
const click = (text: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === text), 'onClick'));
const submit = (text: string) => settle(() => {
  let node: Host | null = find(item => item.type === 'button' && item.textContent === text);
  assert(!node.props.disabled); while (node && node.type !== 'form') node = node.parent;
  assert(node); invoke(node, 'onSubmit', { preventDefault: noop });
});
const accepted = () => container.all().find(node => node.props['aria-label'] === 'Accepted aligned diversity');
async function mount() {
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<AlignmentDiversityPanel />, root!, null); renderer.flushSyncWork(); });
  await click('Load synthetic four-genome example');
}
beforeEach(() => {
  errors = []; downloads = []; held = []; hold = false; container = new Host('root');
  replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
  replace(globalThis, 'BroadcastChannel', undefined);
  replace(globalThis, 'Worker', OwnedWorker);
  const blobs = new Map<string, Blob>(); let id = 0;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:diversity-' + ++id; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', noop);
  replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => ({ href: '', download: '', remove: noop,
    click(this: { href: string; download: string }) { downloads.push({ name: this.download, blob: blobs.get(this.href)! }); } }) });
});
afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
  root = undefined;
  for (const entry of originals.reverse()) {
    if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key);
  }
  originals.length = 0;
});

test('mounted controls calculate with the actual browser worker, export every artifact and restore the exact scientific state', async () => {
  await mount(); await change('Window columns', 'input', '2'); await change('Step columns', 'input', '1');
  await submit('Calculate aligned diversity'); await until(() => !!accepted());
  assert.ok(container.textContent.includes('retained 8/8')); assert.ok(container.textContent.includes('0.208333'));
  assert.ok(container.all().some(node => node.props['aria-label'] === 'Folded biallelic site frequency spectrum for the whole selected interval'));
  assert.ok(container.all().some(node => node.props['aria-label'] === 'Windowed nucleotide diversity per retained site'));
  for (const label of ['Export diversity experiment JSON', 'Export whole and window statistics TSV', 'Export folded spectrum TSV', 'Export original-column evidence TSV', 'Export exact original FASTA', 'Export prepared alignment input']) await click(label);
  const content = await downloads[0].blob.text(), original = await replayAlignmentDiversityExperiment(content);
  assert.equal(accepted()!.props['data-result-id'], original.record.resultId); assert.equal(original.result.windows.length, 7);
  assert.equal(original.result.overall.nucleotideDiversity, 5 / 24); assert.deepEqual(original.result.overall.foldedSpectrum, [2, 1]);
  assert.equal(await downloads[1].blob.text(), exportAlignmentDiversityTsv(original));
  assert.equal(await downloads[2].blob.text(), exportAlignmentDiversitySpectrumTsv(original));
  assert.equal(await downloads[3].blob.text(), exportAlignmentDiversitySitesTsv(original));
  assert.equal(await downloads[4].blob.text(), original.input.alignment.fasta);
  assert.deepEqual(JSON.parse(await downloads[5].blob.text()), original.input);
  await change('Multiallelic columns', 'select', 'exclude'); assert.equal(accepted(), undefined);
  await change('Sampling description', 'textarea', 'A different draft must not relabel saved evidence');
  await settle(() => invoke(control('Analyze prepared input or replay saved experiment', 'input'), 'onChange', {
    currentTarget: { files: [new File([content], 'diversity.json')], value: 'diversity.json' },
  }));
  await until(() => !!accepted()); assert.ok(container.textContent.includes('Verified replay'));
  assert.equal(control('Multiallelic columns', 'select').props.value, 'retain-descriptive');
  assert.equal(control('Window columns', 'input').props.value, '2'); assert.equal(control('Step columns', 'input').props.value, '1');
  assert.equal(control('Sampling description', 'textarea').props.value, original.input.sampling.description);
  assert.equal(accepted()!.props['data-result-id'], original.record.resultId);
}, 20000);

test('draft edits cancel actual owned work and discard a late result; prepared input imports retain exact source', async () => {
  await mount(); hold = true; await submit('Calculate aligned diversity'); await until(() => held.length === 1);
  await change('Multiallelic columns', 'select', 'exclude'); await settle(() => held[0]()); assert.equal(accepted(), undefined);
  assert.equal(find(node => node.type === 'button' && node.textContent === 'Export diversity experiment JSON').props.disabled, true);
  hold = false; await submit('Calculate aligned diversity'); await until(() => !!accepted());
  await click('Export prepared alignment input'); const prepared = JSON.parse(await downloads[0].blob.text());
  prepared.alignment.fasta = '\uFEFF>a\r\nAAAAA\r\n>b\r\nACAAA\r\n>c\r\nAGCAA\r\n>d\r\nGCCAA\r\n';
  await settle(() => invoke(control('Analyze prepared input or replay saved experiment', 'input'), 'onChange', {
    currentTarget: { files: [new File([JSON.stringify(prepared)], 'input.json')], value: 'input.json' },
  }));
  await until(() => !!accepted() && container.textContent.includes('Unavailable: multiallelic sites'));
  assert.equal(control('Multiallelic columns', 'select').props.value, 'retain-descriptive');
  assert.equal(control('Window columns', 'input').props.value, '1000');
  assert.equal(control('Aligned DNA FASTA', 'textarea').props.value, prepared.alignment.fasta);
  await click('Export diversity experiment JSON'); const imported = await replayAlignmentDiversityExperiment(await downloads[1].blob.text());
  assert.equal(imported.result.columnStates, 'RVRRR'); assert.equal(imported.result.overall.tajimaD.value, null);
  await change('Multiallelic columns', 'select', 'exclude'); await submit('Calculate aligned diversity'); await until(() => !!accepted());
  assert.ok(container.textContent.includes('retained 4/5')); assert.ok(container.textContent.includes('explicitly excluded multiallelic: 1'));
}, 20000);

test('all overlapping windows remain accessible in pagination and complete exports', async () => {
  await mount(); const aligned = ['AAAAAAAA', 'ACAAAAAA', 'ACCAAAAA', 'GCCAAAAA'].map((sequence, i) => `>sample_${i}\n${sequence.repeat(20)}\n`).join('');
  await change('Aligned DNA FASTA', 'textarea', aligned); await change('Window columns', 'input', '3'); await change('Step columns', 'input', '2');
  await submit('Calculate aligned diversity'); await until(() => !!accepted());
  assert.ok(container.textContent.includes('Page 1 of 2')); await click('Next diversity windows'); assert.ok(container.textContent.includes('Page 2 of 2'));
  const table = find(node => node.type === 'table' && node.props['aria-label'] === 'All diversity windows');
  assert.equal(table.all().filter(node => node.type === 'tbody')[0].children.length, 30);
  assert.ok(table.textContent.includes('159–160'));
  await click('Export whole and window statistics TSV'); const rows = (await downloads[0].blob.text()).split('\n').filter(row => row.startsWith('window\t'));
  assert.equal(rows.length, 80); assert.match(rows[79], /^window\t80\t159\t160\t/);
  await change('Window plot metric', 'select', 'D'); assert.ok(container.all().some(node => node.props['aria-label'] === 'Windowed conditional Tajima D'));
}, 20000);
