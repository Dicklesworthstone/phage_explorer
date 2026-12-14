import React, { act, createContext, useState } from 'react';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { parseAnalysisRecord, serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import type { AbundanceHellingerOrdination } from '../../../../core/src/analysis/abundance-comparison';
import { executeAbundanceRequest, type AbundanceRequest, type AbundanceWorkResult } from '../../workers/abundance-runtime';
import { AbundanceComparisonPanel } from './AbundanceComparisonPanel';

type Props = Record<string, unknown>;
const noop = () => {};
// Exercise production hooks and handlers with real analysis results. This host
// does not establish browser geometry, focus behavior or physical downloads.
class Node {
  children: Node[] = [];
  parent: Node | null = null;
  constructor(public type: string, public props: Props = {}, public text = '') {}
  append(child: Node) { child.parent?.remove(child); child.parent = this; this.children.push(child); }
  remove(child: Node) { this.children = this.children.filter(node => node !== child); child.parent = null; }
  insert(child: Node, before: Node) { this.append(child); this.children.pop(); this.children.splice(this.children.indexOf(before), 0, child); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
type HostConfig = createReconciler.HostConfig<string, Props, Node, Node, Node,
  never, never, never, never, Node, object, never, ReturnType<typeof setTimeout>, -1, null, null, null, never, never, never>;
let priority = NoEventPriority;
const context = {};
const config: HostConfig = {
  supportsMutation: true, supportsPersistence: false, supportsHydration: false,
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-community-controls-test', extraDevToolsConfig: null,
  bindToConsole: () => noop, createInstance: (type, props) => new Node(type, props), createTextInstance: text => new Node('#text', {}, text),
  appendInitialChild: (parent, child) => parent.append(child), appendChild: (parent, child) => parent.append(child),
  appendChildToContainer: (parent, child) => parent.append(child), insertBefore: (parent, child, before) => parent.insert(child, before),
  insertInContainerBefore: (parent, child, before) => parent.insert(child, before),
  removeChild: (parent, child) => parent.remove(child), removeChildFromContainer: (parent, child) => parent.remove(child),
  clearContainer: parent => { parent.children = []; }, resetTextContent: node => { node.text = ''; },
  commitTextUpdate: (node, _old, value) => { node.text = value; }, commitUpdate: (node, _type, _old, props) => { node.props = props; },
  finalizeInitialChildren: () => false, shouldSetTextContent: () => false,
  getRootHostContext: () => context, getChildHostContext: () => context, getPublicInstance: node => node,
  prepareForCommit: () => null, resetAfterCommit: noop, preparePortalMount: noop,
  scheduleTimeout: setTimeout, cancelTimeout: clearTimeout, noTimeout: -1,
  supportsMicrotasks: true, scheduleMicrotask: queueMicrotask,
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
const renderer = createReconciler(config);
let container: Node, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[], downloads: Blob[];
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await Promise.resolve(); });
  if (errors.length) throw errors[0];
}
function find(predicate: (node: Node) => boolean): Node {
  const node = container.all().find(predicate); assert(node, 'Missing community control'); return node;
}
function invoke(node: Node, handler: string, value: unknown = {}) {
  assert(!node.props.disabled); const callback = node.props[handler]; assert.equal(typeof callback, 'function');
  (callback as (value: unknown) => void)(value);
}
const control = (label: string) => find(node => node.props['aria-label'] === label && ['input', 'select'].includes(node.type));
const change = (label: string, value: string) => settle(() => invoke(control(label), 'onChange', { target: { value } }));
const click = (text: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === text), 'onClick'));
const positions = (samples: string[]) => samples.map(sample => {
  const point = find(node => node.type === 'circle' && node.props['data-sample'] === sample);
  return [Number(point.props.cx), Number(point.props.cy)];
});
function assertProjection(model: AbundanceHellingerOrdination, axes: [number, number]) {
  const points = positions(model.sampleOrder);
  const scales = axes.map((axis, display) => {
    const index = model.coordinates.findIndex(row => Math.abs(row[axis] - model.coordinates[0][axis]) > 1e-8);
    assert(index >= 0, 'This independent fixture must vary on each tested axis');
    return (points[index][display] - points[0][display]) / (model.coordinates[index][axis] - model.coordinates[0][axis]);
  });
  assert(scales[0] > 0 && scales[1] < 0); assert(Math.abs(scales[0] + scales[1]) < 1e-8, 'Both displayed axes use equal coordinate scales');
  for (const [index, point] of points.entries()) for (const [display, axis] of axes.entries()) {
    const expectedDifference = (model.coordinates[index][axis] - model.coordinates[0][axis]) * scales[display];
    assert(Math.abs(point[display] - points[0][display] - expectedDifference) < 1e-8, 'Each displayed coordinate uses the chosen accepted axis');
  }
}

describe('mounted community ordination controls', () => {
  beforeEach(() => {
    errors = []; downloads = []; container = new Node('root');
    replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const blobs = new Map<string, Blob>(); let id = 0;
    replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:community-controls-' + ++id; blobs.set(url, blob); return url; });
    replace(URL, 'revokeObjectURL', (url: string) => blobs.delete(url));
    replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => {
      const anchor = { href: '', download: '', click: noop, remove: noop };
      anchor.click = () => { const blob = blobs.get(anchor.href); assert(blob); downloads.push(blob); }; return anchor;
    } });
  });
  afterEach(async () => {
    if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    root = undefined;
    for (const entry of originals.reverse()) {
      if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key);
    }
    originals.length = 0;
  });

  it('submits explicit axes, changes accepted projections and keeps draft edits out of exports', async () => {
    const loaded = await executeAbundanceRequest({ kind: 'import', filename: 'Independent-samples.csv',
      content: 'taxon,S1,S2,S3,S4\nA,4,0,0,0\nB,0,4,0,0\nC,0,0,4,0\nD,0,0,0,4' });
    const metadata = await executeAbundanceRequest({ kind: 'metadata', dataset: loaded.dataset, options: {},
      content: 'sampleId,habitat\nS1,water\nS2,water\nS3,soil\nS4,soil' });
    const initial = await executeAbundanceRequest({ kind: 'compare', dataset: metadata.dataset,
      options: { groupField: 'habitat', permutations: 19, seed: 7 } });
    const requests: AbundanceRequest[] = [], pending: Promise<AbundanceWorkResult>[] = [];
    let accept!: (value: AbundanceWorkResult) => void;
    function Harness() {
      const [accepted, setAccepted] = useState(initial); accept = setAccepted;
      return <AbundanceComparisonPanel accepted={accepted} disabled={false} run={request => {
        requests.push(structuredClone(request));
        const task = executeAbundanceRequest(request).then(result => { setAccepted(result); return result; });
        pending.push(task); return task;
      }} />;
    }
    const fail = (error: unknown) => errors.push(error);
    root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
    await settle(() => { renderer.updateContainerSync(<Harness />, root!, null); renderer.flushSyncWork(); });
    assert.equal(control('Community ordination').props.value, '');
    await change('Community ordination', '3');
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    let computed!: AbundanceWorkResult;
    await act(async () => { computed = await pending[0]; });
    await settle();
    assert.equal(requests.length, 1); assert.equal(requests[0].kind, 'compare');
    const request = requests[0] as Extract<AbundanceRequest, { kind: 'compare' }>;
    assert.deepEqual(request.options, { groupField: 'habitat', permutationBlock: null, permutations: 19, seed: 7,
      ordinationMetric: 'hellinger', ordinationDimensions: 3 });
    assert.deepEqual(request.dataset, metadata.dataset);
    assert.equal(computed.record!.method.version, '2');
    const model = computed.comparison!.ordination!;
    assert.equal(model.dimensions, 3); assertProjection(model, [0, 1]);
    const originalPositions = positions(model.sampleOrder);
    await change('Community ordination axis pair', '1,2');
    assertProjection(model, [1, 2]);
    assert.notDeepEqual(positions(model.sampleOrder), originalPositions);
    await change('Inspect ordination sample', 'S4');
    assert.equal(find(node => node.type === 'circle' && node.props['data-sample'] === 'S4').props['aria-pressed'], true);
    assert.match(find(node => node.props['data-testid'] === 'community-ordination-selected').textContent, /Selected sample: S4/);
    assert.equal(container.all().filter(node => node.type === 'circle' && node.props['aria-pressed']).length, 1);

    const acceptedPositions = positions(model.sampleOrder), acceptedJson = serializeAnalysisRecord(computed.record!);
    await change('Community ordination', '');
    assert.match(container.textContent, /Draft comparison edits are not applied/);
    assert.equal(find(node => node.props['aria-label'] === 'Accepted community comparison').props['data-result-id'], computed.record!.resultId);
    assert.deepEqual(positions(model.sampleOrder), acceptedPositions);
    assert.equal(control('Community ordination axis pair').props.value, '1,2');
    assert.equal(control('Inspect ordination sample').props.value, 'S4');
    await click('Export community comparison JSON');
    assert.equal(await downloads.at(-1)!.text(), acceptedJson);
    assert.equal((await parseAnalysisRecord(await downloads.at(-1)!.text())).resultId, computed.record!.resultId);
    assert.equal(requests.length, 1, 'Draft and view controls do not recompute or replace accepted evidence');

    const replacement = await executeAbundanceRequest({ kind: 'compare', dataset: metadata.dataset,
      options: { groupField: null, permutations: 19, seed: 11, ordinationMetric: 'hellinger', ordinationDimensions: 2 } });
    await settle(() => accept(replacement));
    assert.equal(control('Community ordination').props.value, '2');
    assert.equal(control('Community grouping field').props.value, '');
    assert.equal(control('Community permutation seed').props.value, '11');
    assert.equal(control('Community ordination axis pair').props.value, '0,1');
    assert.equal(control('Inspect ordination sample').props.value, replacement.comparison!.samples[0]);
    assert.doesNotMatch(container.textContent, /Draft comparison edits are not applied/);
    assertProjection(replacement.comparison!.ordination!, [0, 1]);
    await click('Export community comparison JSON');
    assert.equal(await downloads.at(-1)!.text(), serializeAnalysisRecord(replacement.record!));
  });
});
