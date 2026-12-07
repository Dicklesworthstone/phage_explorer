import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { replayPopulationDifferentiationExperiment, exportPopulationDifferentiationTsv,
  exportPopulationDifferentiationSitesTsv, exportPopulationAssignmentsTsv } from '../../../../core/src/analysis/population-differentiation';
import { PopulationDifferentiationPanel } from './PopulationDifferentiationPanel';
import type { PopulationDifferentiationRequest } from '../../workers/PopulationDifferentiationSession';

type Props = Record<string, unknown>;
const noop = () => {};
// Runs actual mounted controls and real workers. This host does not claim
// browser layout, keyboard focus geometry or physical download coverage.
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-population-controls', extraDevToolsConfig: null,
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
  private worker: Worker; private kind = '';
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  constructor(url: string | URL, options?: WorkerOptions) {
    this.worker = new RealWorker(url, options);
    this.worker.onmessage = event => { const deliver = this.onmessage;
      if (hold && this.kind === 'analyze' && event.data.kind === 'result') held.push(() => deliver?.(event)); else deliver?.(event); };
    this.worker.onerror = event => this.onerror?.(event); this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: PopulationDifferentiationRequest) { this.kind = request.kind; this.worker.postMessage(request); }
  terminate() { this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Missing population result: ' + container.textContent.slice(-1500)); await settle(); }
}
function find(predicate: (node: Host) => boolean): Host {
  const node = container.all().find(predicate); if (!node) throw new Error('Missing population control'); return node;
}
function control(label: string, type: string): Host {
  return find(node => node.type === 'label' && node.textContent.startsWith(label)).all().find(node => node.type === type)!;
}
function invoke(node: Host, event: string, value: unknown = {}) {
  for (let current: Host | null = node; current; current = current.parent) assert(!current.props.disabled, 'Disabled control');
  const handler = node.props[event]; assert.equal(typeof handler, 'function'); (handler as (value: unknown) => void)(value);
}
const change = (label: string, type: string, value: unknown) => settle(() => invoke(control(label, type), 'onChange', { target: { value } }));
const click = (text: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === text), 'onClick'));
const submit = () => settle(() => {
  let node: Host | null = find(item => item.type === 'button' && item.textContent === 'Calculate population differentiation');
  assert(!node.props.disabled); while (node && node.type !== 'form') node = node.parent;
  assert(node); invoke(node, 'onSubmit', { preventDefault: noop });
});
const accepted = () => container.all().find(node => node.props['aria-label'] === 'Accepted population differentiation');
async function mount() {
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<PopulationDifferentiationPanel />, root!, null); renderer.flushSyncWork(); });
  await click('Load synthetic population comparison');
}
beforeEach(() => {
  errors = []; downloads = []; held = []; hold = false; container = new Host('root');
  replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
  replace(globalThis, 'BroadcastChannel', undefined); replace(globalThis, 'Worker', OwnedWorker);
  const blobs = new Map<string, Blob>(); let id = 0;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:population-' + ++id; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', noop);
  replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => ({ href: '', download: '', remove: noop,
    click(this: { href: string; download: string }) { downloads.push({ name: this.download, blob: blobs.get(this.href)! }); } }) });
});
afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); }); root = undefined;
  for (const entry of originals.reverse()) { if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key); }
  originals.length = 0;
});

test('mounted population controls calculate via actual worker, plot negative and unavailable values and export/replay the exact experiment', async () => {
  await mount(); await submit(); await until(() => !!accepted());
  assert.ok(container.textContent.includes('retained 3/3')); assert.ok(container.textContent.includes('0.333333'));
  assert.ok(container.textContent.includes('-1.00000')); assert.ok(container.textContent.includes('Unavailable: zero between diversity'));
  assert.ok(container.all().some(node => node.props['aria-label'] === 'Windowed Hudson F_ST'));
  for (const label of ['Export population experiment JSON', 'Export population statistics TSV', 'Export population site evidence TSV',
    'Export sample assignments TSV', 'Export exact original FASTA', 'Export prepared population input']) await click(label);
  const content = await downloads[0].blob.text(), original = await replayPopulationDifferentiationExperiment(content);
  assert.equal(accepted()!.props['data-result-id'], original.record.resultId); assert.equal(original.result.overall.fst.value, 1 / 3);
  assert.deepEqual(original.result.windows.map(row => row.fst.value), [-1, 1, null]);
  assert.equal(await downloads[1].blob.text(), exportPopulationDifferentiationTsv(original));
  assert.equal(await downloads[2].blob.text(), exportPopulationDifferentiationSitesTsv(original));
  assert.equal(await downloads[3].blob.text(), exportPopulationAssignmentsTsv(original));
  assert.equal(await downloads[4].blob.text(), original.input.alignment.fasta);
  assert.deepEqual(JSON.parse(await downloads[5].blob.text()), original.input);
  await change('Population A sample IDs', 'textarea', 'S1\nS3'); assert.equal(accepted(), undefined);
  await change('Window columns', 'input', '2');
  await settle(() => invoke(control('Analyze prepared population input or replay saved experiment', 'input'), 'onChange', {
    currentTarget: { files: [new File([content], 'comparison.json')], value: 'comparison.json' },
  }));
  await until(() => !!accepted()); assert.ok(container.textContent.includes('Verified replay'));
  assert.equal(control('Population A sample IDs', 'textarea').props.value, 'S1\nS2'); assert.equal(control('Window columns', 'input').props.value, '1');
  assert.equal(accepted()!.props['data-result-id'], original.record.resultId);
}, 20000);

test('assignment edits cancel old work, reject omitted/duplicate membership, and prepared imports retain original bytes', async () => {
  await mount(); hold = true; await submit(); await until(() => held.length === 1);
  await change('Population A sample IDs', 'textarea', 'S1\nS3'); await settle(() => held[0]()); assert.equal(accepted(), undefined);
  assert.equal(find(node => node.type === 'button' && node.textContent === 'Export population experiment JSON').props.disabled, true);
  hold = false; await submit(); await until(() => container.textContent.includes('Assign every exact FASTA'));
  assert.equal(accepted(), undefined); await change('Population B sample IDs', 'textarea', 'S2\nS4');
  await submit(); await until(() => !!accepted()); assert.ok(container.textContent.includes('0.333333'));
  await click('Export prepared population input'); const prepared = JSON.parse(await downloads[0].blob.text());
  prepared.alignment.fasta = '\ufeff>S1\r\nAAAAN\r\n>S2\r\nCAAAN\r\n>S3\r\nACGAN\r\n>S4\r\nCCCAN\r\n';
  await settle(() => invoke(control('Analyze prepared population input or replay saved experiment', 'input'), 'onChange', {
    currentTarget: { files: [new File([JSON.stringify(prepared)], 'input.json')], value: 'input.json' },
  }));
  await until(() => !!accepted() && container.textContent.includes('retained 3/5'));
  assert.equal(control('Window columns', 'input').props.value, '1000'); assert.equal(control('Aligned DNA FASTA', 'textarea').props.value, prepared.alignment.fasta);
  await click('Export population experiment JSON'); const imported = await replayPopulationDifferentiationExperiment(await downloads[1].blob.text());
  assert.equal(imported.result.columnStates, 'RRXRM'); assert.deepEqual(imported.input.populations, prepared.populations);
}, 20000);
