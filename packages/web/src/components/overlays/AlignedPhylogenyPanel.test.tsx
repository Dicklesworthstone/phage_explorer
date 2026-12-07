import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { replayAlignedPhylogenyExperiment } from '../../../../core/src/analysis/aligned-phylogeny';
import { replayRootedPhylogenyExperiment } from '../../../../core/src/analysis/phylogeny-rooting';
import { AlignedPhylogenyPanel } from './AlignedPhylogenyPanel';
import type { AlignedPhylogenyRequest } from '../../workers/AlignedPhylogenySession';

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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-phylogeny-controls', extraDevToolsConfig: null,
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
      if (hold && this.kind === 'infer' && event.data.kind === 'result') held.push(() => deliver?.(event));
      else deliver?.(event);
    };
    this.worker.onerror = event => this.onerror?.(event);
    this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: AlignedPhylogenyRequest) { this.kind = request.kind; this.worker.postMessage(request); }
  terminate() { this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Missing phylogeny result: ' + container.textContent.slice(-1500)); await settle(); }
}
function find(predicate: (node: Host) => boolean): Host {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Missing phylogeny control'); return node;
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
const accepted = () => container.all().find(node => node.props['aria-label'] === 'Accepted aligned phylogeny');
async function mount(receive: (value: { content: string; name: string; kind: 'local' | 'demo' }) => void = noop) {
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<AlignedPhylogenyPanel onAncestralRoot={receive} onTemporalRoot={receive} />, root!, null); renderer.flushSyncWork(); });
  await change('Alignment name', 'input', 'Synthetic refitted cohort');
  await change('Alignment source and homology provenance', 'input', 'Hand-counted nested substitutions');
  await change('Alignment provenance type', 'select', 'demo');
  await change('Sequence distance', 'select', 'jc69');
  await change('Branch lengths', 'select', 'nonnegative-least-squares');
  await change('Already aligned DNA FASTA', 'textarea', '>A\nAAAAAAAA\n>B\nAAAAAAAC\n>C\nAAAAAACC\n');
  await check('I confirm these are homologous');
}
beforeEach(() => {
  errors = []; downloads = []; held = []; hold = false; container = new Host('root');
  replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
  replace(globalThis, 'BroadcastChannel', undefined);
  replace(globalThis, 'Worker', OwnedWorker);
  const blobs = new Map<string, Blob>(); let id = 0;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:phylogeny-' + ++id; blobs.set(url, blob); return url; });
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

test('mounted refit controls compute, export, root, hand off and reopen the same evidence', async () => {
  const handoffs: Array<{ content: string }> = [];
  await mount(value => handoffs.push(value)); await submit('Infer unrooted tree'); await until(() => !!accepted());
  assert.ok(container.textContent.includes('Original negative limbs: 1'));
  await click('Export original and accepted branches TSV'); await click('Export phylogeny experiment JSON');
  const table = await downloads[0].blob.text(), content = await downloads[1].blob.text();
  const experiment = await replayAlignedPhylogenyExperiment(content);
  assert.equal(experiment.options.branchLengths, 'nonnegative-least-squares');
  assert.equal(accepted()!.props['data-result-id'], experiment.record.resultId);
  const row = table.split('\n').map(line => line.split('\t')).find(cells => cells[2] === '"B"' || cells[3] === '"B"')!;
  assert.ok(Number(row[4]) < 0); assert.equal(Number(row[5]), 0);
  await settle(() => invoke(control('Outgroup taxa', 'select'), 'onChange', { target: { selectedOptions: [{ value: 'A' }] } }));
  await change('Root fraction', 'input', '.5'); await change('Outgroup and branch-placement evidence', 'input', 'Synthetic date-independent root');
  await check('I confirm that neither the outgroup'); await submit('Create rooted hypothesis');
  await until(() => container.all().some(node => node.props['data-root-result-id']));
  await click('Use this rooted experiment for ancestral reconstruction'); await click('Use this rooted experiment for temporal diagnostics');
  assert.equal(handoffs.length, 2); assert.equal(handoffs[0].content, handoffs[1].content);
  const rooted = await replayRootedPhylogenyExperiment(handoffs[0].content);
  assert.equal(rooted.record.method.version, '7.0.0'); assert.equal(rooted.unrooted.record.resultId, experiment.record.resultId);
  await change('Branch lengths', 'select', 'nj'); assert.equal(accepted(), undefined);
  await settle(() => invoke(control('Restore verified phylogeny', 'input'), 'onChange', {
    currentTarget: { files: [new File([content], 'fitted.json', { type: 'application/json' })], value: 'fitted.json' },
  }));
  await until(() => !!accepted());
  assert.equal(control('Branch lengths', 'select').props.value, 'nonnegative-least-squares');
  assert.equal(accepted()!.props['data-result-id'], experiment.record.resultId);
}, 20000);

test('changing the estimator cancels owned computation and ignores its late refitted result', async () => {
  await mount(); hold = true; await submit('Infer unrooted tree'); await until(() => held.length === 1);
  await change('Branch lengths', 'select', 'nj');
  await settle(() => held[0]()); assert.equal(accepted(), undefined);
  assert.equal(find(node => node.type === 'button' && node.textContent === 'Export phylogeny experiment JSON').props.disabled, true);
  hold = false; await submit('Infer unrooted tree'); await until(() => !!accepted());
  assert.equal(control('Branch lengths', 'select').props.value, 'nj');
  await click('Export phylogeny experiment JSON');
  const original = await replayAlignedPhylogenyExperiment(await downloads[0].blob.text());
  assert.equal(original.record.method.version, '1.0.0'); assert.equal(original.result.branchFit, undefined);
  assert.ok(original.result.tree.edges.some(edge => edge.length < 0));
}, 20000);
