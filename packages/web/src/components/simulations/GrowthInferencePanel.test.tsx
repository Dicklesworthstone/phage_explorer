import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { GrowthInferencePanel } from './GrowthInferencePanel';
import { jointGrowthFixture } from '../../../../core/src/analysis/joint-growth.fixture';
import { replayGrowthProfile } from '../../../../core/src/analysis/growth-profile';
import { researchStorage } from '../../db/research-storage';
import type { GrowthRequest } from '../../workers/growth-inference.worker';

type Props = Record<string, unknown>;
const noop = () => {};
// Mount the production controls/hooks with real scientific workers. Browser
// layout, physical downloads and IndexedDB implementation are outside this host.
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-growth-controls', extraDevToolsConfig: null,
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
    this.worker.onmessage = event => {
      const deliver = this.onmessage;
      if (hold && this.kind === 'fit' && event.data.kind === 'result') held.push(() => deliver?.(event)); else deliver?.(event);
    };
    this.worker.onerror = event => this.onerror?.(event);
    this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: GrowthRequest) { this.kind = request.kind; this.worker.postMessage(request); }
  terminate() { this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Missing growth result: ' + container.textContent.slice(-1800)); await settle(); }
}
function find(predicate: (node: Host) => boolean): Host {
  const node = container.all().find(predicate); if (!node) throw new Error('Missing growth control'); return node;
}
function input(label: string): Host {
  return find(node => node.type === 'label' && node.textContent.trim().startsWith(label)).all().find(node => node.type === 'input')!;
}
function invoke(node: Host, event: string, value: unknown = {}) {
  for (let current: Host | null = node; current; current = current.parent) assert(!current.props.disabled, 'Disabled control');
  const handler = node.props[event]; assert.equal(typeof handler, 'function'); (handler as (value: unknown) => void)(value);
}
const change = (label: string, value: string) => settle(() => invoke(input(label), 'onChange', { target: { value } }));
const check = (label: string, checked = true) => settle(() => invoke(input(label), 'onChange', { target: { checked } }));
const click = (text: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === text), 'onClick'));
const fit = () => settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
const accepted = () => container.all().find(node => node.props['data-testid'] === 'growth-result');
const profile = () => container.all().find(node => node.props['data-testid'] === 'growth-profile');
const status = () => find(node => node.props['data-testid'] === 'growth-status').textContent;
const select = (id: string) => settle(() => invoke(find(node => node.type === 'select' && String(node.props.id).endsWith('-experiment')), 'onChange', { target: { value: id } }));
const load = (content: string) => settle(() => invoke(find(node => node.type === 'input' && String(node.props.id).endsWith('-file')), 'onChange', {
  currentTarget: { files: [new File([content], 'joint-growth.json', { type: 'application/json' })], value: 'joint-growth.json' },
}));
async function mount(content = JSON.stringify(jointGrowthFixture())) {
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<GrowthInferencePanel />, root!, null); renderer.flushSyncWork(); });
  await load(content); await until(() => status().startsWith('Data loaded.'));
  await change('Adsorption rate', '1e-9'); await change('Mean infection-to-lysis time', '10'); await change('Burst yield', '30');
  await change('Optimizer starts', '1'); await check('Estimate adsorptionRate', false); await check('Estimate latentPeriod', false);
  await check('I have checked');
}
beforeEach(() => {
  errors = []; downloads = []; held = []; hold = false; container = new Host('root');
  replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
  replace(globalThis, 'BroadcastChannel', undefined); replace(globalThis, 'Worker', OwnedWorker);
  replace(researchStorage, 'inspect', async () => ({ entries: [], problems: [] }));
  const blobs = new Map<string, Blob>(); let id = 0;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:growth-' + ++id; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', noop);
  replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => ({ href: '', download: '', remove: noop,
    click(this: { href: string; download: string }) { downloads.push({ name: this.download, blob: blobs.get(this.href)! }); } }) });
});
afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); }); root = undefined;
  for (const entry of originals.reverse()) {
    if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key);
  }
  originals.length = 0;
});

test('mounted joint workflow imports, selects real experiment paths, profiles, exports and freshly reopens evidence', async () => {
  await mount(); await fit(); await until(() => !!accepted());
  const identity = accepted()!.props['data-result-id'];
  assert.ok(container.textContent.includes('6 observations across 2 experiments'));
  assert.ok(container.textContent.includes('Culture 1')); assert.ok(container.textContent.includes('Culture 2'));
  assert.equal(container.all().filter(node => String(node.props['data-testid']).startsWith('growth-experiment-culture-')).length, 2);
  await select('culture-2'); assert.equal(input('Initially infected cells/mL').props.value, '2000');
  assert.ok(container.all().some(node => node.props['aria-label'] === 'Observed and fitted PFU growth curve for Culture 2'));
  const observations = find(node => node.props['aria-label'] === 'Growth observations and residuals');
  assert.equal(observations.all().filter(node => node.type === 'tbody')[0].children.length, 3);
  assert.ok(observations.textContent.includes('63212.1'));
  await click('Compute profile likelihood'); await until(() => !!profile());
  const profileIdentity = profile()!.props['data-result-id'];
  await click('Export growth profile');
  const content = await downloads[0].blob.text(), fresh = await replayGrowthProfile(content);
  assert.equal(fresh.profileRecord.resultId, profileIdentity); assert.equal(fresh.record.resultId, identity);
  assert.ok(fresh.profile.interval95);
  await change('Initially infected cells/mL', '5000');
  assert.equal(accepted()!.props['data-result-id'], identity, 'draft conditions cannot silently alter accepted plots');
  await load(content); await until(() => status().startsWith('Verified:'));
  assert.equal(input('Initially infected cells/mL').props.value, '2000');
  assert.equal(profile()!.props['data-result-id'], profileIdentity);
  await load(JSON.stringify({ ...JSON.parse(content), confidence: .999 }));
  await until(() => status().startsWith('Operation failed;'));
  assert.equal(profile()!.props['data-result-id'], profileIdentity);
}, 20000);

test('cancelling a pending joint refit preserves accepted evidence and ignores the late worker reply', async () => {
  await mount(); await fit(); await until(() => !!accepted());
  const identity = accepted()!.props['data-result-id'];
  hold = true; await change('Burst yield', '80'); await fit(); await until(() => held.length === 1);
  await click('Cancel growth work'); await settle(() => held[0]());
  assert.equal(accepted()!.props['data-result-id'], identity);
  assert.ok(status().startsWith('Growth work cancelled;'));
}, 20000);

test('a joint experiment observed only at time zero retains its own finite OD path', async () => {
  const data = jointGrowthFixture();
  data.experiments[1].observations = Array.from({ length: 3 }, () => ({ timeMin: 0, type: 'OD', value: 2000 / 8e8, sigma: .001 }));
  await mount(JSON.stringify(data)); await fit(); await until(() => !!accepted());
  await select('culture-2');
  const plot = find(node => node.props['aria-label'] === 'Observed and fitted OD growth curve for Culture 2');
  const rendered = plot.all().map(node => ['d', 'points', 'cx', 'cy', 'x', 'y'].map(key => String(node.props[key])).join(',')).join('\n');
  assert.ok(!rendered.includes('NaN')); assert.ok(!rendered.includes('Infinity'));
  assert.ok(plot.all().some(node => node.type === 'polyline'));
}, 20000);
