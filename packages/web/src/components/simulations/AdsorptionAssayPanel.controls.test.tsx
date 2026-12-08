import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { exportAdsorptionTsv, replayAdsorptionRecord, type AdsorptionFit, type AdsorptionInput } from '../../../../core/src/analysis/adsorption-assay';
import type { AdsorptionRequest } from '../../workers/AdsorptionAssaySession';
import { AdsorptionAssayPanel } from './AdsorptionAssayPanel';

type Props = Record<string, unknown>;
const noop = () => {};
/** Mounted production controls and actual Bun Worker computation. This host
 * does not exercise Chromium, layout, physical downloads or focus geometry. */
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-adsorption-controls', extraDevToolsConfig: null,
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
let requests: AdsorptionRequest[], workers: OwnedWorker[];
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
class OwnedWorker {
  private worker: Worker;
  private type = '';
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  constructor(url: string | URL, options?: WorkerOptions) {
    this.worker = new RealWorker(url, options); workers.push(this);
    this.worker.onmessage = event => {
      const deliver = this.onmessage;
      // Hold only delivery of a real completed fit, never its calculation.
      if (hold && this.type === 'fit' && event.data.type === 'result') held.push(() => deliver?.(event));
      else deliver?.(event);
    };
    this.worker.onerror = event => this.onerror?.(event);
    this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: AdsorptionRequest) { this.type = request.type; requests.push(structuredClone(request)); this.worker.postMessage(request); }
  terminate() { this.terminated = true; this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Missing adsorption control state: ' + container.textContent.slice(-1800)); await settle(); }
}
function find(predicate: (node: Host) => boolean): Host {
  const node = container.all().find(predicate); assert.ok(node, 'Missing mounted adsorption control'); return node;
}
function control(label: string, type: string): Host {
  const labelNode = find(node => node.type === 'label' && node.textContent.startsWith(label));
  const node = labelNode.all().find(child => child.type === type); assert.ok(node, 'Missing labelled ' + type); return node;
}
function enabled(node: Host) { for (let current: Host | null = node; current; current = current.parent) assert(!current.props.disabled, 'Disabled control'); }
function invoke(node: Host, event: string, value: unknown = {}) {
  enabled(node); const handler = node.props[event]; assert.equal(typeof handler, 'function'); (handler as (value: unknown) => void)(value);
}
const change = (label: string, type: string, value: unknown) => settle(() => invoke(control(label, type), 'onChange', { target: { value } }));
const click = (text: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === text), 'onClick'));
const submit = () => settle(() => {
  let node: Host | null = find(item => item.type === 'button' && item.textContent === 'Fit controlled adsorption');
  enabled(node); while (node && node.type !== 'form') node = node.parent;
  assert.ok(node); invoke(node, 'onSubmit', { preventDefault: noop });
});
const file = (label: string, text: string, name: string) => settle(() => invoke(control(label, 'input'), 'onChange', {
  currentTarget: { files: [new File([text], name)], value: name },
}));
const accepted = () => container.all().find(node => node.props['data-testid'] === 'adsorption-result');
async function mount() {
  const fail = (cause: unknown) => errors.push(cause);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<AdsorptionAssayPanel />, root!, null); renderer.flushSyncWork(); });
  await click('Load synthetic adsorption example');
}
beforeEach(() => {
  errors = []; downloads = []; held = []; hold = false; requests = []; workers = []; container = new Host('root');
  replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  replace(globalThis, 'window', { addEventListener: noop, removeEventListener: noop });
  replace(globalThis, 'BroadcastChannel', undefined); replace(globalThis, 'Worker', OwnedWorker);
  const blobs = new Map<string, Blob>(); let id = 0;
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:adsorption-controls-' + ++id; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', noop);
  replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => ({ href: '', download: '', remove: noop,
    click(this: { href: string; download: string }) { downloads.push({ name: this.download, blob: blobs.get(this.href)! }); } }) });
});
afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
  root = undefined; for (const worker of workers) if (!worker.terminated) worker.terminate();
  for (const entry of originals.reverse()) {
    if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key);
  }
  originals.length = 0;
});

test('mounted adsorption controls fit independent analytic rates in a real worker and replay complete source-bound exports', async () => {
  await mount(); await submit(); await until(() => !!accepted());
  assert.ok(container.textContent.includes('Conditional adsorption k: 6.93147e-10'));
  assert.ok(container.textContent.includes('Background loss d: 0.0693147')); assert.ok(container.textContent.includes('Status: estimated'));
  assert.ok(container.textContent.includes('SYNTHETIC — NOT EMPIRICAL ADSORPTION EVIDENCE'));
  const support = find(node => node.props['data-testid'] === 'adsorption-support');
  assert.equal(support.all().filter(node => node.type === 'td' && node.textContent === 'crossed').length, 4);
  assert.equal(accepted()!.all().filter(node => node.type === 'svg' && node.props.role === 'img').length, 2);
  for (const label of ['Export adsorption evidence JSON', 'Export accepted adsorption input JSON', 'Export all adsorption measurements and profile TSV']) await click(label);
  const content = await downloads[0].blob.text(), record = await replayAdsorptionRecord(content), fit = record.fields.fit.value as unknown as AdsorptionFit;
  assert.equal(accepted()!.props['data-result-id'], record.resultId);
  assert.ok(Math.abs(fit.adsorptionRateMlPerCellMin! - Math.log(2) / 1e9) < 1e-19);
  assert.ok(Math.abs(fit.backgroundLossPerMin! - Math.log(2) / 10) < 1e-11);
  assert.equal(fit.fitted.length, 9); assert.ok(fit.deviance! < 1e-15);
  assert.equal(await downloads[1].blob.text(), record.inputs[0].data);
  assert.equal(await downloads[2].blob.text(), exportAdsorptionTsv(record));
  const profile = (await downloads[2].blob.text()).split('parameter\tvalue\tdelta_deviance\tnuisance_rate\n')[1].trim().split('\n');
  assert.equal(profile.length, fit.profile.length); assert.ok(fit.profile.length > 50);
  await click('Next adsorption profile values'); assert.ok(container.textContent.includes('Profile rows 51–100'));
  const input = JSON.parse(record.inputs[0].data as string) as AdsorptionInput;
  await change('Adsorption experiment title', 'input', 'Unapplied title must not relabel accepted evidence');
  assert.ok(container.textContent.includes('Draft edits are not applied'));
  await click('Export adsorption evidence JSON'); assert.equal(await downloads[3].blob.text(), content);
  await file('Restore and verify adsorption evidence JSON', content, 'saved-adsorption.json');
  await until(() => container.textContent.includes('Saved numerical evidence verified by fresh replay.'));
  assert.equal(accepted()!.props['data-result-id'], record.resultId);
  assert.equal(control('Adsorption experiment title', 'input').props.value, input.title);
  assert.equal(control('Run 2 host density (cells/mL)', 'input').props.value, String(input.runs[1].hostCellsPerMl));
  assert.ok(!container.textContent.includes('Draft edits are not applied'));
  assert.deepEqual(requests.map(request => request.type), ['fit', 'replay']);
}, 20000);

test('mounted cancellation discards a late adsorption result and keeps accepted rates and exports through draft edits', async () => {
  await mount(); await submit(); await until(() => !!accepted());
  const originalId = accepted()!.props['data-result-id'];
  await click('Export adsorption evidence JSON'); const original = await downloads[0].blob.text();
  await change('Adsorption experiment title', 'input', 'Superseded worker experiment');
  hold = true; await submit(); await until(() => held.length === 1);
  assert.throws(() => enabled(control('Adsorption experiment title', 'input')), /Disabled control/);
  await click('Cancel adsorption work'); assert.equal(workers[1].terminated, true);
  await change('Adsorption experiment title', 'input', 'Accepted experiment after cancellation');
  await settle(() => held[0]()); assert.equal(accepted()!.props['data-result-id'], originalId);
  await click('Export adsorption evidence JSON'); assert.equal(await downloads[1].blob.text(), original);
  hold = false; await submit(); await until(() => accepted()!.props['data-result-id'] !== originalId);
  assert.ok(accepted()!.textContent.includes('Accepted experiment after cancellation'));
  assert.ok(container.textContent.includes('Conditional adsorption k: 6.93147e-10'));
  await click('Export accepted adsorption input JSON');
  assert.equal(JSON.parse(await downloads[2].blob.text()).title, 'Accepted experiment after cancellation');
}, 20000);

test('mounted adsorption replay rejects rehashed false rates without replacing accepted measurements', async () => {
  await mount(); await submit(); await until(() => !!accepted());
  await click('Export adsorption evidence JSON'); const content = await downloads[0].blob.text(), record = await parseAnalysisRecord(content);
  (record.fields.fit.value as unknown as AdsorptionFit).adsorptionRateMlPerCellMin = 999;
  const forged = await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) });
  const originalId = accepted()!.props['data-result-id'];
  await file('Restore and verify adsorption evidence JSON', serializeAnalysisRecord(forged), 'rehashed-false-adsorption.json');
  await until(() => container.textContent.includes('Recomputed adsorption fit, support, measurements or interpretation differs'));
  assert.equal(accepted()!.props['data-result-id'], originalId);
  await click('Export adsorption evidence JSON'); assert.equal(await downloads[1].blob.text(), content);
}, 20000);

test('mounted controls replay genuine archived version 1 and explicitly refit its exact original input under version 2', async () => {
  const original = await Bun.file(new URL('../../../../core/src/analysis/fixtures/controlled-adsorption-v1.json', import.meta.url)).text();
  const saved = await parseAnalysisRecord(original);
  assert.equal(saved.resultId, 'bc27a39a395bff5be9cae7c883059edd07ca443bbdaf37e524cdc9d71cc3f265');
  await mount(); await file('Restore and verify adsorption evidence JSON', original, 'archived-adsorption-v1.json');
  await until(() => container.textContent.includes('Saved numerical evidence verified by fresh replay.'));
  assert.equal(accepted()!.props['data-result-id'], saved.resultId);
  assert.ok(container.textContent.includes('Legacy method version 1'));
  await click('Export adsorption evidence JSON');
  assert.equal(await downloads[0].blob.text(), serializeAnalysisRecord(saved));
  await click('Refit accepted adsorption input using current method');
  await until(() => accepted()!.props['data-result-id'] !== saved.resultId);
  assert.ok(!container.textContent.includes('Legacy method version'));
  await click('Export adsorption evidence JSON');
  const current = await replayAdsorptionRecord(await downloads[1].blob.text());
  assert.equal(current.method.version, '2'); assert.equal(current.inputs[0].data, saved.inputs[0].data);
  assert.deepEqual(requests.map(request => request.type), ['replay', 'fit']);
}, 20000);
