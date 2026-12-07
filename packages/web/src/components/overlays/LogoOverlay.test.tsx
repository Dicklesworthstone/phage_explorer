import React, { act, createContext } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { computeSequenceLogo, executeSequenceLogoRequest } from '../../../../core/src/analysis/sequence-logo';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { LogoOverlay, SequenceLogoCoverage } from './LogoOverlay';
import { OverlayProvider, useOverlay } from './OverlayProvider';

describe('Sequence-logo observation coverage presentation', () => {
  it('renders unavailable evidence separately from observed zero information and preserves denominators', () => {
    const columns = computeSequenceLogo(['AN-A', 'CN--', 'GN--', 'TN--']);
    const html = renderToStaticMarkup(<SequenceLogoCoverage columns={columns} sequenceCount={4} />);
    expect(html).toContain('4 alignment columns; 4 equally weighted sequences; 2 columns without resolved observations');
    expect(html).toContain('<td>1</td><td>4/4</td><td>0</td><td>0</td><td>A:1 C:1 G:1 T:1</td><td>2.000000</td>');
    expect(html).toContain('<td>2</td><td>0/4</td><td>4</td><td>0</td><td>A:0 C:0 G:0 T:0</td><td>Unavailable</td><td>Unavailable</td><td>Unavailable</td>');
    expect(html).toContain('<td>3</td><td>0/4</td><td>0</td><td>4</td>');
    expect(html).toContain('<td>4</td><td>1/4</td><td>0</td><td>3</td><td>A:1 C:0 G:0 T:0</td><td>0.000000</td>');
    expect(html).toContain('An observed zero can result from the small-sample correction');
  });

  it('renders all imported columns using the same observations carried in portable results', async () => {
    const result = await executeSequenceLogoRequest({ name: 'Private protein alignment', alphabet: 'protein',
      source: { kind: 'local', description: 'Aligned records', reference: null },
      content: '>one\nAX-\n>two\nAB-\n>three\nAU-\n>four\nAZ-\n' });
    const html = renderToStaticMarkup(<SequenceLogoCoverage columns={result.columns} sequenceCount={result.alignment.rows.length} />);
    expect(html).toContain('3 alignment columns; 4 equally weighted sequences; 2 columns without resolved observations');
    expect(html).toContain('<td>1</td><td>4/4</td><td>0</td><td>0</td>');
    expect(html).toContain('A:4 R:0 N:0 D:0 C:0 Q:0 E:0 G:0 H:0 I:0 L:0 K:0 M:0 F:0 P:0 S:0 T:0 W:0 Y:0 V:0');
    expect(html).toContain('<td>2</td><td>0/4</td><td>4</td><td>0</td>');
    expect(html).not.toContain('NaN');
  });
});

type Props = Record<string, unknown>;
const noop = () => {};
// Native host mounts actual controls, hooks and context. Focus geometry and
// browser layout are outside this harness; asynchronous scientific work is real.
class HostNode {
  children: HostNode[] = [];
  parent: HostNode | null = null;
  constructor(public type: string, public props: Props = {}, public text = '') {}
  append(child: HostNode) { child.parent?.remove(child); child.parent = this; this.children.push(child); }
  remove(child: HostNode) { this.children = this.children.filter(node => node !== child); child.parent = null; }
  insert(child: HostNode, before: HostNode) { this.append(child); this.children.pop(); this.children.splice(this.children.indexOf(before), 0, child); }
  closest() { return null; }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  all(): HostNode[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
type HostConfig = createReconciler.HostConfig<string, Props, HostNode, HostNode, HostNode,
  never, never, never, never, HostNode, object, never, ReturnType<typeof setTimeout>, -1,
  null, null, null, never, never, never>;
let priority = NoEventPriority;
const context = {};
const hostConfig: HostConfig = {
  supportsMutation: true, supportsPersistence: false, supportsHydration: false,
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-explorer-native-logo-test',
  extraDevToolsConfig: null, bindToConsole: () => noop,
  createInstance: (type, props) => new HostNode(type, props), createTextInstance: text => new HostNode('#text', {}, text),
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
const renderer = createReconciler(hostConfig);
let container: HostNode, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[];
let controls: ReturnType<typeof useOverlay>;
let downloads: Array<{ name: string; blob: Blob }>;
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
function ControlBridge() { controls = useOverlay(); return null; }
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(done => setTimeout(done, 10)); });
  if (errors.length) throw errors[0];
}
async function setup() {
  const fail = (error: unknown) => errors.push(error);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => {
    renderer.updateContainerSync(<OverlayProvider><ControlBridge /><LogoOverlay repository={null} currentPhage={null} /></OverlayProvider>, root!, null);
    renderer.flushSyncWork();
  });
  await settle(() => controls.open('logo'));
  await click('Custom MSA');
}
function find(predicate: (node: HostNode) => boolean) {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Missing logo control; text: ' + container.textContent.slice(-1500));
  return node;
}
function invoke(node: HostNode, name: string, event: unknown = {}) {
  if (node.props.disabled) throw new Error('Tried to invoke disabled control: ' + node.textContent);
  const handler = node.props[name]; if (typeof handler !== 'function') throw new Error('Missing actual handler ' + name);
  handler(event);
}
const button = (label: string) => find(node => node.type === 'button' && node.textContent === label);
const click = (label: string) => settle(() => invoke(button(label), 'onClick'));
const edit = (value: string) => settle(() => invoke(find(node => node.type === 'textarea'), 'onChange', { target: { value } }));
const alphabet = (value: string) => settle(() => invoke(find(node => node.type === 'select'), 'onChange', { target: { value } }));
function holdNextDigest() {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let held = false, release: (() => void) | undefined;
  replace(crypto.subtle, 'digest', (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    if (held) return digest(algorithm, data);
    held = true;
    return new Promise<ArrayBuffer>((resolve, reject) => { release = () => { void digest(algorithm, data).then(resolve, reject); }; });
  });
  return () => { if (!release) throw new Error('Expected pending digest'); release(); };
}
const originalAlignment = '\uFEFF>first original source\r\nAN.-\r\n>second\r\nCN.A\r\n';

describe('Mounted sequence-logo import, replay and asynchronous ownership', () => {
  beforeEach(() => {
    errors = []; downloads = []; container = new HostNode('root');
    const browser = Object.assign(new EventTarget(), { innerWidth: 1200,
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) });
    replace(globalThis, 'window', browser); replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const blobs = new Map<string, Blob>(); let next = 0;
    replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:native-logo-' + ++next; blobs.set(url, blob); return url; });
    replace(URL, 'revokeObjectURL', (url: string) => { blobs.delete(url); });
    replace(globalThis, 'document', { createElement: () => {
      const anchor = { href: '', download: '', click: noop };
      anchor.click = () => { const blob = blobs.get(anchor.href); if (!blob) throw new Error('Unknown download'); downloads.push({ name: anchor.download, blob }); };
      return anchor;
    } });
  });
  afterEach(async () => {
    if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
    root = undefined;
    for (const { owner, key, descriptor } of originals.reverse()) {
      if (descriptor) Object.defineProperty(owner, key, descriptor); else Reflect.deleteProperty(owner, key);
    }
    originals.length = 0;
  });

  it('imports actual controls, exports exact source and reloads BOM-prefixed JSON with full recomputation', async () => {
    await setup(); await edit(originalAlignment); await click('Parse & Use Alignment');
    expect(container.textContent).toContain('4 alignment columns; 2 equally weighted sequences; 2 columns without resolved observations');
    await click('Export replayable logo JSON'); await click('Export complete logo TSV');
    expect(downloads.map(item => item.name)).toEqual(['sequence-logo.json', 'sequence-logo.tsv']);
    const content = await downloads[0].blob.text();
    expect(JSON.parse(content).inputs[0].data.content).toBe(originalAlignment);
    expect(await downloads[1].blob.text()).toContain('first\toriginal source\tAN.-');
    await edit('\uFEFF' + content); await click('Parse & Use Alignment');
    expect(container.textContent).toContain('Saved alignment recomputed and verified');
    expect(find(node => node.type === 'textarea').props.value).toBe(originalAlignment);
    expect(find(node => node.type === 'select').props.value).toBe('dna');
  });

  for (const change of ['edit', 'alphabet', 'mode', 'close'] as const) {
    it('rejects a late saved-record replay after ' + change, async () => {
      const saved = await executeSequenceLogoRequest({ name: 'Saved source', alphabet: 'dna', content: originalAlignment,
        source: { kind: 'local', description: 'Private alignment', reference: null } });
      await setup(); await edit(serializeAnalysisRecord(saved.record));
      const release = holdNextDigest(); await click('Parse & Use Alignment');
      expect(container.textContent).toContain('Parsing…');
      if (change === 'edit') await edit('>new\nAAA');
      if (change === 'alphabet') await alphabet('protein');
      if (change === 'mode') await click('Gene-start motif');
      if (change === 'close') await settle(() => controls.close('logo'));
      await settle(release);
      if (change === 'close') await settle(() => controls.open('logo'));
      if (change === 'mode') await click('Custom MSA');
      expect(container.textContent).not.toContain('Saved alignment recomputed and verified');
      expect(container.textContent).not.toContain('Reproducible logo export');
      expect(container.textContent).toContain('No custom alignment loaded yet');
      if (change === 'edit') expect(find(node => node.type === 'textarea').props.value).toBe('>new\nAAA');
      if (change === 'alphabet') expect(find(node => node.type === 'select').props.value).toBe('protein');
      expect(button('Parse & Use Alignment').props.disabled).toBe(false);
    });
  }

  for (const change of ['edit', 'close', 'unmount'] as const) {
    it('cannot download from an obsolete export after ' + change, async () => {
      await setup(); await edit(originalAlignment); await click('Parse & Use Alignment');
      const release = holdNextDigest(); await click('Export replayable logo JSON');
      if (change === 'edit') await edit('>new\nAAA');
      if (change === 'close') await settle(() => controls.close('logo'));
      if (change === 'unmount') await settle(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
      await settle(release);
      expect(downloads).toHaveLength(0);
      expect(container.textContent).not.toContain('Exported complete alignment identities');
      if (change === 'edit') {
        await click('Parse & Use Alignment'); await click('Export replayable logo JSON');
        expect(downloads).toHaveLength(1);
        expect(JSON.parse(await downloads[0].blob.text()).inputs[0].data.content).toBe('>new\nAAA');
      }
    });
  }
});
