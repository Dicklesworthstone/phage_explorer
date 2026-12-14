import React, { act, createContext } from 'react';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { exportLocalGenomeBundle, importLocalGenomes } from '../../../../core/src/genome-import';
import { parseCommandPlan, serializeCommandPlan } from '../../../../core/src/command-session';
import { parseWorkflowResults } from '../../../../core/src/workflow-results';
import { replayResearchTape } from '../../../../tui/src/research-replay';
import type { ResearchWorkerRequest } from '../../workers/research-workflow.worker';
import { useLocalGenomes } from '../../db/local-genomes';
import { ResearchWorkflowPanel } from './ResearchWorkflowPanel';

type Props = Record<string, unknown>;
const noop = () => {};
// Mount production controls and hooks, with real workers. This host makes no
// claim about browser geometry, focus layout or physical download behavior.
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-workflow-input-test', extraDevToolsConfig: null,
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
const renderer = createReconciler(config), RealWorker = globalThis.Worker;
let container: Node, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[];
let downloads: Blob[], holdExtension: boolean, holdRebinding: boolean, heldReplies: Array<() => void>;
let priorGenomes: ReturnType<typeof useLocalGenomes.getState>;
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
class OwnedWorker {
  private worker: Worker;
  private type = '';
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  constructor(url: string | URL, options?: WorkerOptions) {
    this.worker = new RealWorker(url, options);
    this.worker.onmessage = event => {
      const deliver = this.onmessage;
      if (this.type === 'plan-add-genomes' && holdExtension || this.type === 'plan-rebind' && holdRebinding) heldReplies.push(() => deliver?.(event));
      else deliver?.(event);
    };
    this.worker.onerror = event => this.onerror?.(event);
    this.worker.onmessageerror = event => this.onmessageerror?.(event);
  }
  postMessage(request: ResearchWorkerRequest) { this.type = request.type; this.worker.postMessage(request); }
  terminate() { this.worker.terminate(); }
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(resolve => setTimeout(resolve, 10)); });
  if (errors.length) throw errors[0];
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Expected workflow controls; tail: ' + container.textContent.slice(-1600)); await settle(); }
}
function find(predicate: (node: Node) => boolean): Node {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Missing workflow control.'); return node;
}
function invoke(node: Node, event: string, value: unknown = {}) {
  assert(!node.props.disabled, 'Control is disabled: ' + node.textContent);
  const fn = node.props[event]; assert.equal(typeof fn, 'function'); (fn as (value: unknown) => void)(value);
}
const click = (label: string) => settle(() => invoke(find(node => node.type === 'button' && node.textContent === label), 'onClick'));
async function setup(withNavigation = false) {
  const original = await importLocalGenomes({ name: 'old.fa', text: '\uFEFF>OLD\r\nGGCCGGGG\r\n' });
  const extra = await importLocalGenomes({ name: 'new.fa', text: '>NEW\nAAAAGGGG\n' });
  const contentId = original.genomes[0].phage.localGenome!.contentId;
  const plan = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1, name: 'Saved private plan',
    context: { bundle: exportLocalGenomeBundle(original.genomes) },
    commands: [{ actionId: 'overlay.gcSkew', parameters: { contentId, windowSize: 4, stepSize: 4 } },
      ...(withNavigation ? [{ actionId: 'nav.goto', parameters: { contentId, geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 4 } }] : [])] });
  useLocalGenomes.setState({ genomes: original.genomes });
  const fail = (error: unknown) => errors.push(error);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(<ResearchWorkflowPanel />, root!, null); renderer.flushSyncWork(); });
  const label = find(node => node.type === 'label' && node.textContent.startsWith('Review command plan JSON'));
  await settle(() => invoke(label.all().find(node => node.type === 'input')!, 'onChange', {
    currentTarget: { files: [new File([plan], 'saved-plan.json', { type: 'application/json' })], value: 'saved-plan.json' },
  }));
  await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-review'));
  return { original, extra, plan };
}

describe('mounted saved-plan input controls', () => {
  beforeEach(() => {
    errors = []; downloads = []; heldReplies = []; holdExtension = false; holdRebinding = false; container = new Node('root');
    priorGenomes = useLocalGenomes.getState();
    replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    replace(globalThis, 'window', Object.assign(new EventTarget(), { innerWidth: 1200,
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) }));
    replace(globalThis, 'Worker', OwnedWorker);
    const blobs = new Map<string, Blob>(); let id = 0;
    replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:plan-input-test-' + ++id; blobs.set(url, blob); return url; });
    replace(URL, 'revokeObjectURL', (url: string) => blobs.delete(url));
    replace(globalThis, 'document', { body: { appendChild: noop }, createElement: () => {
      const anchor = { href: '', download: '', click: noop, remove: noop };
      anchor.click = () => { const blob = blobs.get(anchor.href); assert(blob); downloads.push(blob); }; return anchor;
    } });
  });
  afterEach(async () => {
    if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    root = undefined; useLocalGenomes.setState(priorGenomes, true);
    for (const entry of originals.reverse()) {
      if (entry.descriptor) Object.defineProperty(entry.owner, entry.key, entry.descriptor); else Reflect.deleteProperty(entry.owner, entry.key);
    }
    originals.length = 0;
  });

  it('extends a reopened plan through the actual button while retaining its previous computed output', async () => {
    const f = await setup();
    await click('Compute command plan');
    await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-output'));
    const output = find(node => node.props['aria-label'] === 'Computed plan outputs').textContent;
    await settle(() => useLocalGenomes.setState({ genomes: [...f.original.genomes, ...f.extra.genomes] }));
    await click('Add imported genomes to editable plan');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-status').textContent.includes('Added 1 captured genomes'));
    assert.equal(find(node => node.props['aria-label'] === 'Command plan genomes').children.length, 2);
    assert.equal(find(node => node.props['aria-label'] === 'Computed plan outputs').textContent, output);
    assert.match(find(node => node.props['data-testid'] === 'workflow-plan-output-identity').textContent, /draft has changed/);
    await click('Export editable command plan');
    const exported = parseCommandPlan(await downloads[0].text());
    assert.deepEqual(exported.commands, parseCommandPlan(f.plan).commands);
    const sources = await importLocalGenomes({ name: 'extended.json', text: (exported.context as { bundle: string }).bundle });
    assert.deepEqual(sources.genomes, [...f.original.genomes, ...f.extra.genomes]);
  }, 30000);

  it('rejects a late actual-worker extension after cancellation and a newer accepted edit', async () => {
    const f = await setup();
    await settle(() => useLocalGenomes.setState({ genomes: [...f.original.genomes, ...f.extra.genomes] }));
    holdExtension = true;
    await click('Add imported genomes to editable plan');
    await until(() => heldReplies.length === 1);
    await click('Cancel current work');
    const label = find(node => node.type === 'label' && node.textContent === 'Command plan name ');
    await settle(() => invoke(label.all().find(node => node.type === 'input')!, 'onChange', { target: { value: 'Newer accepted edit' } }));
    await click('Apply plan name');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-review').textContent.includes('Newer accepted edit'));
    await settle(() => heldReplies[0]());
    assert.equal(find(node => node.props['aria-label'] === 'Command plan genomes').children.length, 1);
    assert.match(find(node => node.props['data-testid'] === 'workflow-plan-review').textContent, /Newer accepted edit/);
    assert.doesNotMatch(find(node => node.props['data-testid'] === 'workflow-plan-status').textContent, /Added 1 captured genomes/);
  }, 30000);

  it('previews explicit new sources without execution and computes a separate replayable baseline only after acceptance', async () => {
    const f = await setup();
    await click('Compute command plan');
    await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-output'));
    const originalOutput = find(node => node.props['aria-label'] === 'Computed plan outputs').textContent;
    await click('Export computed workflow');
    const originalTape = await downloads.at(-1)!.text();
    await settle(() => useLocalGenomes.setState({ genomes: [...f.original.genomes, ...f.extra.genomes] }));
    await click('Add imported genomes to editable plan');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-status').textContent.includes('Added 1 captured genomes'));
    await click('Export editable command plan');
    const originalDraft = parseCommandPlan(await downloads.at(-1)!.text());
    const oldId = f.original.genomes[0].phage.localGenome!.contentId, newId = f.extra.genomes[0].phage.localGenome!.contentId;
    await settle(() => invoke(find(node => node.type === 'select' && node.props['data-source-id'] === oldId), 'onChange', { target: { value: newId } }));
    await click('Review new source bindings');
    await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-bindings-review'));
    assert.match(find(node => node.props['aria-label'] === 'Reviewed source bindings').textContent, /OLD.*NEW/);
    assert.match(find(node => node.props['aria-label'] === 'Commands with new sources').textContent, /Step 1/);
    assert.equal(find(node => node.props['aria-label'] === 'Computed plan outputs').textContent, originalOutput);
    assert.equal(find(node => node.props['data-testid'] === 'workflow-plan-review').children[0].textContent,
      'Saved private plan · 1 requested commands · 2 embedded genomes.');
    await click('Keep current plan');
    await click('Export editable command plan');
    assert.deepEqual(parseCommandPlan(await downloads.at(-1)!.text()), originalDraft);
    await click('Review new source bindings');
    await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-bindings-review'));
    await click('Use recipe with new genomes');
    await click('Export editable command plan');
    const rebound = parseCommandPlan(await downloads.at(-1)!.text());
    assert.equal(rebound.name, 'Saved private plan (new sources)');
    assert.deepEqual(rebound.commands, [{ actionId: 'overlay.gcSkew', parameters: { contentId: newId, windowSize: 4, stepSize: 4 } }]);
    assert.deepEqual(rebound.context, originalDraft.context, 'Every captured original survives source rebinding');
    assert.equal(find(node => node.props['aria-label'] === 'Computed plan outputs').textContent, originalOutput);
    await click('Export computed workflow');
    assert.equal(await downloads.at(-1)!.text(), originalTape, 'Old expectations still belong to their original inputs');
    await click('Compute command plan');
    await until(() => find(node => node.props['aria-label'] === 'Computed plan outputs').textContent !== originalOutput);
    await click('Export all computed results');
    const archiveText = await downloads.at(-1)!.text(), archive = await parseWorkflowResults(archiveText);
    assert.deepEqual(archive.records[0].fields.windows.value, [
      { start: 0, end: 4, g: 0, c: 0, resolvedBases: 4, skew: null, cumulative: 0 },
      { start: 4, end: 8, g: 4, c: 0, resolvedBases: 4, skew: 1, cumulative: 1 },
    ]);
    assert.equal((await replayResearchTape(archive.tapeJson, { captureResults: true })).allResultsJson, archiveText);
    assert.equal(parseCommandPlan(f.plan).name, 'Saved private plan');
  }, 30000);

  it('keeps the accepted draft and previous result when a coordinate-dependent step blocks source reuse', async () => {
    const f = await setup(true);
    await click('Compute command plan');
    await until(() => container.all().some(node => node.props['data-testid'] === 'workflow-plan-output'));
    const output = find(node => node.props['aria-label'] === 'Computed plan outputs').textContent;
    await settle(() => useLocalGenomes.setState({ genomes: [...f.original.genomes, ...f.extra.genomes] }));
    await click('Add imported genomes to editable plan');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-status').textContent.includes('Added 1 captured genomes'));
    await click('Export editable command plan');
    const previous = await downloads.at(-1)!.text();
    await settle(() => invoke(find(node => node.type === 'select' && node.props['data-source-id'] === f.original.genomes[0].phage.localGenome!.contentId),
      'onChange', { target: { value: f.extra.genomes[0].phage.localGenome!.contentId } }));
    await click('Review new source bindings');
    await until(() => container.all().some(node => node.props.role === 'alert' && node.textContent.includes('Step 2')));
    assert.equal(container.all().some(node => node.props['data-testid'] === 'workflow-plan-bindings-review'), false);
    assert.equal(find(node => node.props['aria-label'] === 'Computed plan outputs').textContent, output);
    await click('Export editable command plan');
    assert.equal(await downloads.at(-1)!.text(), previous);
  }, 30000);

  it('ignores a cancelled late source review after a newer accepted edit', async () => {
    const f = await setup();
    await settle(() => useLocalGenomes.setState({ genomes: [...f.original.genomes, ...f.extra.genomes] }));
    await click('Add imported genomes to editable plan');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-status').textContent.includes('Added 1 captured genomes'));
    await settle(() => invoke(find(node => node.type === 'select' && node.props['data-source-id'] === f.original.genomes[0].phage.localGenome!.contentId),
      'onChange', { target: { value: f.extra.genomes[0].phage.localGenome!.contentId } }));
    holdRebinding = true;
    await click('Review new source bindings');
    await until(() => heldReplies.length === 1);
    await click('Cancel current work');
    const label = find(node => node.type === 'label' && node.textContent === 'Command plan name ');
    await settle(() => invoke(label.all().find(node => node.type === 'input')!, 'onChange', { target: { value: 'Keep original source' } }));
    await click('Apply plan name');
    await until(() => find(node => node.props['data-testid'] === 'workflow-plan-review').textContent.includes('Keep original source'));
    await settle(() => heldReplies[0]());
    assert.equal(container.all().some(node => node.props['data-testid'] === 'workflow-plan-bindings-review'), false);
    await click('Export editable command plan');
    const accepted = parseCommandPlan(await downloads.at(-1)!.text());
    assert.equal(accepted.name, 'Keep original source');
    assert.deepEqual(accepted.commands, parseCommandPlan(f.plan).commands);
  }, 30000);
});
