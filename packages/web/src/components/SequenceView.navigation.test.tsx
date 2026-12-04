import React, { act, createContext, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { usePhageStore } from '@phage-explorer/state';
import { computeSequenceDiff } from '@phage-explorer/comparison';
import { ComparisonDiffView } from './overlays/ComparisonOverlay';
import { SequenceView } from './SequenceView';
import { resetKeyboardManager } from '../keyboard/KeyboardManager';
import { useWebPreferences } from '../store/createWebStore';
import { importLocalGenomes, serializeAnalysisRecord, type PhageFull } from '@phage-explorer/core';
import type { PhageRepository, ProteinDomain } from '../db';
import { ProteinDomainOverlay } from './overlays/ProteinDomainOverlay';
import { OverlayProvider, useOverlay } from './overlays/OverlayProvider';
import { PangenomeInversionPanel } from './overlays/PangenomeGraphOverlay';
import { executePangenomeRequest, type PangenomeRequest } from '../workers/PangenomeSession';
import { PhylodynamicsOverlay } from './overlays/PhylodynamicsOverlay';
import { resetNCBIRateLimit } from '../api/rate-limit';
import { parseTemporalSampleTable } from '../../../core/src/analysis/temporal-signal';
import { CoalescentSkylinePanel } from './overlays/CoalescentSkylinePanel';
import { executeTemporalRequest, temporalSkylineRequest, TemporalSignalSession, type TemporalRequest, type TemporalWorker } from '../workers/TemporalSignalSession';

type Props = Record<string, unknown>;
const noop = () => {};

/** Native host nodes retain actual React handlers and refs. The real sequence
 * renderer runs against a no-op 2D drawing surface; this is not browser/pixel QA.
 */
class HostNode extends EventTarget {
  children: HostNode[] = [];
  parent: HostNode | null = null;
  width = 640;
  height = 320;
  clientWidth = 640;
  clientHeight = 320;
  dataset: Record<string, unknown> = {};
  style = { setProperty: noop };
  classList = { add: noop, remove: noop };
  draws = 0;
  constructor(public type: string, public props: Props = {}, public text = '') { super(); }
  // Focus geometry belongs to the browser journeys, not this native host.
  closest() { return null; }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 320, width: 640, height: 320 }; }
  getContext(type: string) {
    if (type !== '2d') return null;
    const values: Record<string, unknown> = { canvas: this, measureText: (text: string) => ({ width: text.length * 8 }),
      createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }),
      fillRect: () => { this.draws++; }, drawImage: () => { this.draws++; }, fillText: () => { this.draws++; } };
    return new Proxy(values, { get: (target, key) => Reflect.get(target, key) ?? noop });
  }
  append(child: HostNode) {
    if (child.parent) child.parent.children = child.parent.children.filter(node => node !== child);
    child.parent = this; this.children.push(child);
  }
  remove(child: HostNode) { this.children = this.children.filter(node => node !== child); child.parent = null; }
  insert(child: HostNode, before: HostNode) {
    this.append(child); this.children.pop(); this.children.splice(this.children.indexOf(before), 0, child);
  }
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-explorer-native-navigation-test',
  extraDevToolsConfig: null, bindToConsole: () => noop,
  createInstance: (type, props) => new HostNode(type, props), createTextInstance: text => new HostNode('#text', {}, text),
  appendInitialChild: (parent, child) => parent.append(child),
  appendChild: (parent, child) => parent.append(child), appendChildToContainer: (parent, child) => parent.append(child),
  insertBefore: (parent, child, before) => parent.insert(child, before),
  insertInContainerBefore: (parent, child, before) => parent.insert(child, before),
  removeChild: (parent, child) => parent.remove(child), removeChildFromContainer: (parent, child) => parent.remove(child),
  clearContainer: parent => { parent.children = []; }, resetTextContent: node => { node.text = ''; },
  commitTextUpdate: (node, _old, value) => { node.text = value; },
  commitUpdate: (node, _type, _old, props) => { node.props = props; },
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

const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
const frames = new Map<number, ReturnType<typeof setTimeout>>();
let frameId = 0;
let container: HostNode;
let root: ReturnType<typeof renderer.createContainer> | undefined;
let errors: unknown[];
let originalPreferences: Pick<ReturnType<typeof useWebPreferences.getState>, 'scanlines' | 'glow'>;

function replaceGlobal(key: string, value: unknown) {
  originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

async function settle(action: () => void = noop) {
  await act(async () => {
    renderer.flushSyncFromReconciler(action);
    // The production hook coalesces actual renderer callbacks at 50 ms.
    await new Promise(resolve => setTimeout(resolve, 80));
  });
  if (errors.length) throw errors[0];
}
async function mount(element: React.ReactNode) {
  const fail = (error: unknown) => errors.push(error);
  root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  await settle(() => { renderer.updateContainerSync(element, root!, null); renderer.flushSyncWork(); });
}
function find(predicate: (node: HostNode) => boolean): HostNode {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Expected native host control is absent.');
  return node;
}
function labelled(label: string): HostNode { return find(node => node.props['aria-label'] === label); }
function invoke(node: HostNode, name: string, event: unknown = {}) {
  const handler = node.props[name];
  if (typeof handler !== 'function') throw new Error(`Missing actual component handler: ${name}`);
  handler(event);
}
function position(): string { return find(node => node.props.className === 'sequence-view__jump-status').textContent; }
function navigation() {
  const { scrollPosition, zoomScale, viewMode, readingFrame } = usePhageStore.getState();
  return { scrollPosition, zoomScale, viewMode, readingFrame };
}
async function jump(value: string) {
  await settle(() => invoke(find(node => node.props.className === 'sequence-view__jump-input'), 'onChange', { target: { value } }));
  await settle(() => invoke(find(node => node.props.className === 'sequence-view__jump-form'), 'onSubmit', { preventDefault: noop }));
}

beforeEach(() => {
  errors = []; container = new HostNode('root');
  originalPreferences = { scanlines: useWebPreferences.getState().scanlines, glow: useWebPreferences.getState().glow };
  const document = Object.assign(new EventTarget(), { documentElement: new HostNode('html'), hidden: false,
    activeElement: null, createElement: (type: string) => new HostNode(type) });
  const window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    setTimeout, clearTimeout, matchMedia: (query: string) => Object.assign(new EventTarget(), {
      matches: query.includes('reduced-motion') || query.includes('prefers-color-scheme: dark'),
    }) });
  replaceGlobal('window', window); replaceGlobal('document', document);
  replaceGlobal('navigator', { maxTouchPoints: 0, userAgent: 'phage-explorer-native-test' });
  replaceGlobal('getComputedStyle', () => ({ paddingLeft: '6' }));
  replaceGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  replaceGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++frameId;
    frames.set(id, setTimeout(() => { frames.delete(id); callback(performance.now()); }, 16));
    return id;
  });
  replaceGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(frames.get(id)); frames.delete(id); });
  replaceGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  usePhageStore.getState().reset();
  useWebPreferences.setState({ scanlines: false, glow: false });
});

afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
  root = undefined;
  resetKeyboardManager();
  for (const timer of frames.values()) clearTimeout(timer);
  frames.clear();
  usePhageStore.getState().reset();
  useWebPreferences.setState(originalPreferences);
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originalGlobals.clear();
});

describe('mounted comparison viewport ownership (native host, real 2D renderer)', () => {
  it('isolates initial state, actual jumps/clicks/wheel/diff navigation, zoom and view controls in both directions', async () => {
    usePhageStore.setState({ scrollPosition: 1234, zoomScale: 2, viewMode: 'aa', readingFrame: -2 });
    const before = navigation();
    const sequenceA = 'G'.repeat(10000), sequenceB = 'G'.repeat(9999) + 'C';
    await mount(<ComparisonDiffView diff={computeSequenceDiff(sequenceA, sequenceB)} sequenceA={sequenceA} sequenceB={sequenceB} />);
    expect(labelled('DNA view').props['aria-checked']).toBe(true);
    expect(position()).toContain('Pos: 0/10,000');
    expect(navigation()).toEqual(before);

    await settle(() => invoke(labelled('Next diff'), 'onClick'));
    expect(position()).not.toContain('Pos: 0/');
    await jump('4000');
    expect(position()).not.toContain('Pos: 0/');
    const bar = find(node => node.props.title === 'Tap or click to jump');
    await settle(() => invoke(bar, 'onClick', { currentTarget: bar, clientX: 300 }));
    const canvas = labelled('Genome sequence canvas');
    await settle(() => invoke(canvas, 'onClick', { clientX: 100, clientY: 40 }));
    const beforeWheel = position();
    await settle(() => canvas.parent!.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), {
      deltaX: 0, deltaY: 400, deltaMode: 0, ctrlKey: false,
    })));
    expect(position()).not.toBe(beforeWheel);
    await settle(() => invoke(labelled('Zoom in'), 'onClick'));
    await settle(() => invoke(labelled('Dual view'), 'onClick'));
    await settle(() => invoke(find(node => String(node.props['aria-label']).startsWith('Cycle reading frame, currently')), 'onClick'));
    await settle(() => invoke(labelled('DNA view'), 'onClick'));
    expect(navigation()).toEqual(before);
    expect(canvas.draws).toBeGreaterThan(0);

    await jump('6000');
    const localPosition = position(), localZoom = find(node => node.props.className === 'sequence-view__zoom-label').textContent;
    await settle(() => usePhageStore.setState({ scrollPosition: 20, zoomScale: 0.5, viewMode: 'dual', readingFrame: 1 }));
    expect(position()).toBe(localPosition);
    expect(find(node => node.props.className === 'sequence-view__zoom-label').textContent).toBe(localZoom);
    expect(labelled('DNA view').props['aria-checked']).toBe(true);
    expect(navigation()).toEqual({ scrollPosition: 20, zoomScale: 0.5, viewMode: 'dual', readingFrame: 1 });
  });

  it('preserves the ordinary explorer control path and incoming store navigation', async () => {
    usePhageStore.setState({ viewMode: 'dna', scrollPosition: 0, readingFrame: 0, zoomScale: 1 });
    await mount(<SequenceView sequence={'ACGT'.repeat(2500)} height={320} />);
    await jump('4000');
    expect(usePhageStore.getState().scrollPosition).toBeGreaterThan(3000);
    expect(position()).toContain(usePhageStore.getState().scrollPosition.toLocaleString());
    await settle(() => invoke(labelled('Zoom in'), 'onClick'));
    expect(usePhageStore.getState().zoomScale).toBeGreaterThan(1);
    await settle(() => invoke(labelled('Amino Acids view'), 'onClick'));
    expect(usePhageStore.getState().viewMode).toBe('aa');
    await settle(() => invoke(find(node => String(node.props['aria-label']).startsWith('Cycle reading frame, currently')), 'onClick'));
    expect(usePhageStore.getState().readingFrame).toBe(1);
    await settle(() => invoke(labelled('DNA view'), 'onClick'));
    await settle(() => usePhageStore.getState().setScrollPosition(8000));
    expect(position()).toContain(usePhageStore.getState().scrollPosition.toLocaleString());
    expect(usePhageStore.getState().scrollPosition).toBeGreaterThan(7500);
  });
});

describe('sequence text reader', () => {
  const button = (label: string) => find(node => node.type === 'button' && node.textContent === label);
  const read = () => container.all().filter(node => node.type === 'textarea').map(node => node.props.value);
  const status = () => find(node => node.props.role === 'status' && node.textContent.includes('indices')).textContent;
  const click = (label: string) => settle(() => invoke(button(label), 'onClick'));

  it('pages and jumps through bounded exact text, follows the grid again and leaves explorer position intact', async () => {
    const sequence = 'ACGT'.repeat(32);
    await mount(<SequenceView sequence={sequence} height={320} />);
    expect(read()).toEqual([]);
    await click('Read sequence as text');
    expect(read()).toEqual([sequence.slice(0, 60)]);
    await click('Next passage');
    expect(status()).toContain('DNA indices 60 through 119');
    await click('Next passage');
    expect(read()).toEqual([sequence.slice(120)]);
    expect(button('Next passage').props['aria-disabled']).toBe(true);
    await click('Next passage');
    expect(read()).toEqual([sequence.slice(120)]);
    await click('Previous passage');
    expect(read()).toEqual([sequence.slice(60, 120)]);
    const index = find(node => node.type === 'input' && node.props.type === 'number');
    const submit = button('Read from index').parent!;
    await settle(() => invoke(index, 'onChange', { target: { value: '127' } }));
    await settle(() => invoke(submit, 'onSubmit', { preventDefault: noop }));
    expect(read()).toEqual(['T']);
    expect(status()).toContain('127 through 127');
    await settle(() => invoke(index, 'onChange', { target: { value: '-1' } }));
    await settle(() => invoke(submit, 'onSubmit', { preventDefault: noop }));
    expect(read()).toEqual(['T']);
    expect(usePhageStore.getState().scrollPosition).toBe(0);
    await click('Follow grid position');
    expect(read()).toEqual([sequence.slice(0, 60)]);
    await click('Read sequence as text');
    expect(read()).toEqual([]);
  });

  it('uses the same frame and left-to-right display order in amino acid and dual mode, including partial edges', async () => {
    await mount(<SequenceView sequence="ATGAAATAGC" height={320} />);
    await click('Read sequence as text');
    await settle(() => usePhageStore.setState({ viewMode: 'aa', readingFrame: 0 }));
    expect(read()).toEqual(['MK*']);
    await settle(() => usePhageStore.setState({ viewMode: 'aa', readingFrame: -1 }));
    // Reverse complement GCT ATT TCA T translates AIS; the viewport reads left to right.
    expect(read()).toEqual(['SIA']);
    await settle(() => usePhageStore.setState({ viewMode: 'dual' }));
    expect(read()).toEqual(['ATGAAATAGC', 'SIA']);
    const index = find(node => node.type === 'input' && node.props.type === 'number');
    const submit = button('Read from index').parent!;
    await settle(() => invoke(index, 'onChange', { target: { value: '9' } }));
    await settle(() => invoke(submit, 'onSubmit', { preventDefault: noop }));
    expect(read()).toEqual(['C', 'A']);
    await settle(() => usePhageStore.setState({ readingFrame: 0 }));
    await settle(() => invoke(index, 'onChange', { target: { value: '9' } }));
    await settle(() => invoke(submit, 'onSubmit', { preventDefault: noop }));
    expect(read()).toEqual(['C']);
    expect(container.textContent).toContain('No complete codon overlaps');
  });
});

function domainSource(prefix: string, copies = 1) {
  const phages: PhageFull[] = [1, 2, 3].map(id => ({
    id, name: prefix + ' ' + ['A', 'B', 'C'][id - 1], accession: prefix + id,
    slug: prefix + id, genomeLength: 300, gcContent: 50, family: null, host: null,
    morphology: null, lifecycle: null, description: null, baltimoreGroup: 'I', genomeType: 'dsDNA',
    pdbIds: [], hasModel: false, codonUsage: null,
    genes: [{ id: 7, name: prefix + ' ' + ['A', 'B', 'C'][id - 1] + ' CDS',
      locusTag: prefix + '-CDS', startPos: 0, endPos: 299, strand: '+', product: 'protein', type: 'CDS' }],
  }));
  const reads = { domains: 0, catalog: 0 };
  const repository = {
    listPhages: async () => { reads.catalog++; return phages; },
    getAnnotationMeta: async (): Promise<Record<string, unknown> | null> => ({ release: prefix + '-release', eValue: 1e-10 }),
    getProteinDomains: async (id: number): Promise<ProteinDomain[]> => {
      reads.domains++;
      return Array.from({ length: id === 1 ? copies : 1 }, (_, index) => ({
        id: id * 10 + index, phageId: id, geneId: 7, locusTag: prefix + '-CDS',
        domainId: id === 3 ? prefix + '-unique' : prefix + '-shared',
        domainName: id === 3 ? prefix + ' unique domain' : prefix + ' shared domain',
        domainType: 'Pfam', start: 1, end: 20, score: 42, eValue: 1e-8, description: prefix + ' evidence',
      }));
    },
  };
  return { phages, repository, reads };
}
function domainGate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function DomainView({ repository, phage, open }: { repository: PhageRepository | null; phage: PhageFull; open: boolean }) {
  const overlays = useOverlay();
  useEffect(() => {
    if (open) overlays.open('proteinDomains'); else overlays.close('proteinDomains');
  }, [open, overlays.open, overlays.close]);
  return <ProteinDomainOverlay repository={repository} currentPhage={phage} />;
}
async function showDomains(source: ReturnType<typeof domainSource>, id = 1, open = true, missing = false) {
  const tree = <OverlayProvider><DomainView repository={missing ? null : source.repository as unknown as PhageRepository}
    phage={source.phages[id - 1]} open={open} /></OverlayProvider>;
  if (!root) await mount(tree);
  else await settle(() => { renderer.updateContainerSync(tree, root!, null); renderer.flushSyncWork(); });
  await settle();
}
const domainButton = (label: string) => find(node => node.type === 'button' && node.textContent === label);
const domainPlot = () => labelled('Protein domain chord plot');
const domainPair = () => find(node => node.props['data-testid'] === 'protein-domain-pair-summary').textContent;
const domainText = () => container.textContent;
const domainClick = (label: string) => settle(() => invoke(domainButton(label), 'onClick'));

describe('mounted protein annotation source ownership (native host; no browser layout claim)', () => {
  it('replaces same-ID annotations and provenance, retains selected pair identities, and rejects retired replies', async () => {
    const a = domainSource('Alpha'), b = domainSource('Beta', 2), late = domainSource('Retired');
    await showDomains(a);
    expect(domainText()).toContain('1 domain in 1 gene');
    await settle(() => invoke(find(node => node.type === 'button' && node.textContent.startsWith('Alpha A CDS')), 'onClick'));
    expect(domainText()).toContain('Alpha shared domain');
    await domainClick('Chord plot (cross-phage)');
    expect(domainPlot().textContent).toContain('Alpha C');
    await settle(() => invoke(domainPlot().all().find(node => node.type === 'path')!, 'onClick'));
    expect(domainPair()).toBe('Alpha A ↔ Alpha B • score 1.000 • shared 1 domains');
    await showDomains(a, 3);
    expect(domainPair()).toBe('Alpha A ↔ Alpha B • score 1.000 • shared 1 domains');

    const domains = domainGate(), metadata = domainGate();
    const bRead = b.repository.getProteinDomains;
    b.repository.getProteinDomains = async id => { await domains.promise; return bRead(id); };
    b.repository.getAnnotationMeta = async () => { await metadata.promise; return null; };
    await showDomains(b);
    expect(domainText()).not.toContain('Alpha');
    expect(container.all().some(node => node.props['aria-label'] === 'Protein domain chord plot')).toBe(false);
    await settle(domains.resolve);
    expect(domainPlot().textContent).toContain('Beta C');
    await settle(() => invoke(domainPlot().all().find(node => node.type === 'path')!, 'onClick'));
    expect(domainPair()).toBe('Beta A ↔ Beta B • score 0.500 • shared 1 domains');
    await settle(() => invoke(find(node => node.props['data-testid'] === 'how-do-i-know-this-trigger'), 'onClick'));
    expect(domainText()).toContain('Release unavailable');
    expect(domainText()).toContain('Annotation-wide threshold unavailable');
    expect(domainText()).not.toContain('38.2');
    expect(domainText()).not.toContain('1e-5');
    await settle(metadata.resolve);
    expect(domainText()).toContain('Release unavailable');

    const lateDomains = domainGate(), lateMetadata = domainGate();
    const lateRead = late.repository.getProteinDomains;
    late.repository.getProteinDomains = async id => { await lateDomains.promise; return lateRead(id); };
    late.repository.getAnnotationMeta = async () => { await lateMetadata.promise; return { release: 'retired-release', eValue: 1e-30 }; };
    await showDomains(late);
    await showDomains(b);
    await settle(() => { lateDomains.resolve(); lateMetadata.resolve(); });
    expect(domainPlot().textContent).toContain('Beta C');
    expect(domainText()).not.toContain('Retired'); expect(domainText()).not.toContain('retired-release');
    await domainClick('Per-gene view');
    expect(domainText()).toContain('2 domains in 1 gene');
    expect(domainText()).not.toContain('Beta shared domain');
    await settle(() => invoke(find(node => node.type === 'button' && node.textContent.startsWith('Beta A CDS')), 'onClick'));
    expect(domainText()).toContain('Beta shared domain');
  });

  it('exposes read errors, retries without remounting and cancels close/replaced catalog reads', async () => {
    const a = domainSource('Alpha'), b = domainSource('Beta', 2), late = domainSource('Retired');
    await showDomains(a);
    const bRead = b.repository.getProteinDomains;
    b.repository.getProteinDomains = async () => { throw new Error('fixture: domains unavailable'); };
    b.repository.getAnnotationMeta = async () => { throw new Error('fixture: metadata unavailable'); };
    await showDomains(b);
    expect(domainText()).toContain('Could not load protein domain annotations');
    expect(domainText()).toContain('fixture: domains unavailable');
    expect(domainText()).toContain('Annotation provenance could not be loaded');
    expect(domainText()).not.toContain('No protein domain annotations available');
    b.repository.getProteinDomains = bRead;
    b.repository.getAnnotationMeta = async () => null;
    await domainClick('Retry');
    expect(domainText()).toContain('2 domains in 1 gene');
    expect(domainText()).not.toContain('fixture:');

    const bList = b.repository.listPhages;
    b.repository.listPhages = async () => { throw new Error('fixture: catalog unavailable'); };
    await domainClick('Chord plot (cross-phage)');
    expect(domainText()).toContain('Failed to load chord plot data');
    expect(domainText()).toContain('fixture: catalog unavailable');
    b.repository.listPhages = bList;
    await domainClick('Retry');
    expect(domainPlot().textContent).toContain('Beta C');
    const catalog = domainGate();
    late.repository.listPhages = async () => { await catalog.promise; return late.phages; };
    await showDomains(late);
    const beforeClose = late.reads.domains;
    await showDomains(late, 1, false);
    await settle(catalog.resolve);
    expect(late.reads.domains).toBe(beforeClose);
    expect(container.all().some(node => node.props['data-testid'] === 'overlay-proteinDomains')).toBe(false);
    await showDomains(b);
    expect(domainPlot().textContent).toContain('Beta C');
    expect(domainText()).not.toContain('Retired');
    await showDomains(b, 1, true, true);
    expect(domainText()).toContain('Genome repository unavailable.');
    expect(container.all().some(node => node.props['aria-label'] === 'Protein domain chord plot')).toBe(false);
    await showDomains(a);
    expect(domainPlot().textContent).toContain('Alpha C');
  });
});

describe('mounted inversion controls (native host; no browser download or layout claim)', () => {
  it('reports a real serialization failure without submitting or changing the accepted graph, and allows retry', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'source.fa', content: '>ref\nACGTACGT\n>query\nACGTTCGT' });
    const parent = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, alignment: 'provided' } });
    // Exercise the real plain-JSON serializer guard on corrupted in-memory state,
    // without replacing the serializer or allocating an oversized genome fixture.
    const corrupt = { ...parent, record: { ...parent.record!, parameters: { ...parent.record!.parameters, nonFinite: NaN } } };
    const submissions: PangenomeRequest[] = [];
    const run = async (request: PangenomeRequest) => { submissions.push(request); };
    await mount(<PangenomeInversionPanel accepted={corrupt} busy={false} run={run} />);
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(find(node => node.props.role === 'alert').textContent).toContain('finite numbers and plain JSON values');
    expect(submissions).toHaveLength(0);
    expect(corrupt.graph).toBe(parent.graph); expect(corrupt.record.resultId).toBe(parent.record!.resultId);
    expect(Number.isNaN(corrupt.record.parameters.nonFinite)).toBe(true);
    expect(find(node => node.type === 'button' && node.props.type === 'submit').props.disabled).toBe(false);
    await settle(() => { renderer.updateContainerSync(<PangenomeInversionPanel accepted={parent} busy={false} run={run} />, root!, null); renderer.flushSyncWork(); });
    expect(container.all().some(node => node.props.role === 'alert')).toBe(false);
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(1);
    if (submissions[0].kind !== 'inversions') throw new Error('Expected a retried inversion request.');
    expect(submissions[0].parentContent).toBe(serializeAnalysisRecord(parent.record!));
  });

  it('handles a deferred scan rejection while retaining the accepted inversion table and permits a successful retry', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'source.fa',
      content: '>ref\nGGTAAACGTCAGCGAC\n>query\nGGTACTGACGTTCGAC' });
    const parent = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, alignment: 'provided', referenceId: 'ref' } });
    const accepted = await executePangenomeRequest({ kind: 'inversions', parentContent: serializeAnalysisRecord(parent.record!),
      options: { minimumLength: 8, flankLength: 4, minimumChangedBases: 2 } });
    const submissions: PangenomeRequest[] = [];
    let rejectRun: (cause: unknown) => void = () => { throw new Error('No scan is pending.'); };
    const run = async (request: PangenomeRequest) => {
      submissions.push(request);
      if (submissions.length === 1) await new Promise<void>((_resolve, reject) => { rejectRun = reject; });
    };
    await mount(<PangenomeInversionPanel accepted={accepted} busy={false} run={run} />);
    const resultId = accepted.inversions!.record.resultId;
    const table = labelled('Exact inversion-compatible block coordinates').textContent;
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    await settle(() => rejectRun(new Error('Inversion worker transport disconnected.')));
    expect(find(node => node.props.role === 'alert').textContent).toBe('Inversion worker transport disconnected.');
    expect(find(node => node.props['data-testid'] === 'pangenome-inversions').props['data-result-id']).toBe(resultId);
    expect(labelled('Exact inversion-compatible block coordinates').textContent).toBe(table);
    expect(container.textContent).toContain('Submitted minimum length / flank / changed bases: 8 / 4 / 2');
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(2);
    expect(container.all().some(node => node.props.role === 'alert')).toBe(false);
    expect(labelled('Exact inversion-compatible block coordinates').textContent).toBe(table);
    expect(accepted.inversions!.record.resultId).toBe(resultId);
    for (const request of submissions) {
      if (request.kind !== 'inversions') throw new Error('Expected a submitted inversion request.');
      expect(request.parentContent).toBe(accepted.inversions!.parentContent);
    }
  });

  it('submits actual search settings and exports the accepted result despite subsequent draft edits', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'inversion.fa',
      content: '>ref\nGGTAAACGTCAGCGAC\n>query\nGGTACTGACGTTCGAC' });
    const computedParent = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, alignment: 'provided', referenceId: 'ref' } });
    const originalParent = '\uFEFF' + JSON.stringify(computedParent.record, null, 2).replaceAll('\n', '\r\n') + '\r\n';
    const parent = await executePangenomeRequest({ kind: 'import', filename: 'parent.json', content: originalParent });
    const submissions: PangenomeRequest[] = [];
    const run = async (request: PangenomeRequest) => { submissions.push(structuredClone(request)); };
    await mount(<PangenomeInversionPanel accepted={parent} busy={false} run={run} />);
    const input = (label: string) => find(node => node.type === 'label' && node.textContent.startsWith(label))
      .all().find(node => node.type === 'input')!;
    const edit = (label: string, value: string) => settle(() => invoke(input(label), 'onChange', { target: { value } }));
    await edit('Minimum block length', '8'); await edit('Exact flank length', '4');
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(1);
    expect(submissions[0].kind).toBe('inversions');
    if (submissions[0].kind !== 'inversions') throw new Error('Expected the actual inversion request.');
    expect(submissions[0].options).toEqual({ minimumLength: 8, flankLength: 4, minimumChangedBases: 2 });
    expect(submissions[0].parentContent).toBe(originalParent);
    const accepted = await executePangenomeRequest(submissions[0]);
    await settle(() => { renderer.updateContainerSync(<PangenomeInversionPanel accepted={accepted} busy={false} run={run} />, root!, null); renderer.flushSyncWork(); });
    expect(container.textContent).toContain('1 inversion-compatible block');
    const table = labelled('Exact inversion-compatible block coordinates');
    expect(table.textContent).toContain('query'); expect(table.textContent).toContain('[4, 12)');
    expect(container.textContent).toContain('shorter alternatives at that center are not listed');
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(2);
    const rescanned = await executePangenomeRequest(submissions[1]);
    expect(rescanned.inversions!.parentContent).toBe(originalParent);
    expect(rescanned.inversions!.record.resultId).toBe(accepted.inversions!.record.resultId);
    await edit('Minimum block length', '999');
    expect(container.textContent).toContain('Edited settings are not applied');
    const blobs: Blob[] = [], filenames: string[] = [];
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL, createElement = document.createElement;
    URL.createObjectURL = blob => {
      if (!(blob instanceof Blob)) throw new Error('Expected an exported experiment Blob.');
      blobs.push(blob); return 'blob:native-fixture';
    };
    URL.revokeObjectURL = noop;
    Object.assign(document, { body: { appendChild: noop }, createElement: (tag: string) => {
      if (tag !== 'a') return createElement(tag);
      const anchor = { href: '', download: '', click: noop, remove: noop };
      anchor.click = () => { filenames.push(anchor.download); };
      return anchor;
    } });
    try {
      await settle(() => invoke(find(node => node.type === 'button' && node.textContent === 'Export inversion experiment JSON'), 'onClick'));
      await settle(() => invoke(find(node => node.type === 'button' && node.textContent === 'Export inversion blocks TSV'), 'onClick'));
      expect(filenames).toEqual(['pangenome-inversion-signatures.json', 'pangenome-inversion-signatures.tsv']);
      const exported = JSON.parse(await blobs[0].text());
      expect(exported.resultId).toBe(accepted.inversions!.record.resultId);
      expect(exported.parameters.minimumLength).toBe(8);
      expect(await blobs[1].text()).toContain('inv1\tquery\t4\t12\t4\t12\t4\t12\t8\t8');
    } finally {
      URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl; document.createElement = createElement;
    }
    await edit('Minimum block length', '2.5');
    expect(container.textContent).toContain('require whole numbers');
    expect(find(node => node.type === 'button' && node.props.type === 'submit').props.disabled).toBe(true);
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(2);
  });

  it('requires a supplied coordinate alignment and prevents submission while a worker is busy', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'unaligned.fa', content: '>ref\nACGTACGT\n>query\nACGTTCGT' });
    const computed = await executePangenomeRequest({ kind: 'analyze', input: loaded.input, options: { ...loaded.options, alignment: 'global' } });
    let calls = 0;
    const run = async (_request: PangenomeRequest) => { calls++; };
    await mount(<PangenomeInversionPanel accepted={computed} busy={false} run={run} />);
    expect(container.textContent).toContain('Supply an external coordinate alignment');
    expect(container.all().some(node => node.type === 'form')).toBe(false);
    const supplied = await executePangenomeRequest({ kind: 'analyze', input: loaded.input, options: { ...loaded.options, alignment: 'provided' } });
    await settle(() => { renderer.updateContainerSync(<PangenomeInversionPanel accepted={supplied} busy run={run} />, root!, null); renderer.flushSyncWork(); });
    expect(find(node => node.type === 'fieldset').props.disabled).toBe(true);
    await settle(() => invoke(find(node => node.type === 'form'), 'onSubmit', { preventDefault: noop }));
    expect(calls).toBe(0);
  });
});

function ncbiSources(sampleCount = 1) {
  const sources = ['Alpha', 'Beta', 'Retired'].map((name, index) => ({
    phage: { ...domainSource(name).phages[0], id: 1, name: `${name} query` },
    repository: {} as PhageRepository,
    uid: String(index + 11), accession: `AB${100001 + index}.1`,
    sequence: ['ACGT'.repeat(8001), 'TGCA'.repeat(8002), 'GATTACA'.repeat(4400)][index],
    date: ['2024', '2025-03-04', 'not collected'][index],
  })).map((source, index) => ({ ...source, records: Array.from({ length: sampleCount }, (_, recordIndex) => ({
    uid: String(Number(source.uid) * 100 + recordIndex),
    accession: recordIndex === 0 ? source.accession : `AB${200001 + index * 100 + recordIndex}.1`,
    sequence: 'G'.repeat(recordIndex) + source.sequence + 'T'.repeat(recordIndex),
    date: sampleCount === 1 ? source.date : `${2020 + recordIndex}-06-01`,
  })) }));
  const requests: Array<{ source: string; stage: string; limit: string | null; signal: AbortSignal | null | undefined }> = [];
  let held: { source: string; stage: string; gate: ReturnType<typeof domainGate> } | null = null;
  let badVersion = false;
  replaceGlobal('fetch', async (input: URL | RequestInfo, init?: RequestInit) => {
    // This fixture exercises ownership, not rate-limiter wall time. The API
    // suite separately checks real queued and streamed cancellation behavior.
    resetNCBIRateLimit();
    const url = new URL(String(input));
    const stage = url.pathname.includes('esearch') ? 'search' : url.pathname.includes('esummary') ? 'summary' : 'fasta';
    const source = sources.find(row => stage === 'search' ? url.searchParams.get('term')?.startsWith(row.phage.name + ' AND')
      : url.searchParams.get('id') === row.records.map(record => stage === 'summary' ? record.uid : record.accession).join(','));
    if (!source) throw new Error(`Unexpected fixture request: ${url.pathname}`);
    requests.push({ source: source.phage.name, stage, limit: url.searchParams.get('retmax'), signal: init?.signal });
    if (held?.source === source.phage.name && held.stage === stage) await held.gate.promise;
    if (stage === 'search') return Response.json({ esearchresult: { count: String(source.records.length),
      idlist: source.records.map(record => record.uid), querytranslation: source.phage.name } });
    if (stage === 'summary') return Response.json({ result: Object.fromEntries(source.records.map(record => [record.uid, {
      caption: record.accession.split('.')[0], accessionversion: record.accession, title: source.phage.name,
      organism: source.phage.name, slen: record.sequence.length, subtype: 'collection_date', subname: record.date,
    }])) });
    return new Response(source.records.map(record => {
      const accession = badVersion ? record.accession.replace(/\.1$/, '.9') : record.accession;
      return `>${accession} ${source.phage.name}\r\n${record.sequence}\r\n`;
    }).join(''));
  });
  resetNCBIRateLimit();
  return { sources, requests,
    hold(source: typeof sources[number], stage: string) { held = { source: source.phage.name, stage, gate: domainGate() }; },
    release() { const previous = held; held = null; previous?.gate.resolve(); },
    mismatch(value: boolean) { badVersion = value; },
  };
}
function NcbiView({ source, open = true, onReturn = noop }: {
  source: ReturnType<typeof ncbiSources>['sources'][number]; open?: boolean; onReturn?: () => void;
}) {
  const overlays = useOverlay();
  useEffect(() => {
    if (open) overlays.open('phylodynamics'); else overlays.close('phylodynamics');
  }, [open, overlays.open, overlays.close]);
  return <PhylodynamicsOverlay repository={source.repository} currentPhage={source.phage} onReturnToLocal={onReturn} />;
}
async function showNcbi(source: ReturnType<typeof ncbiSources>['sources'][number], open = true, onReturn = noop) {
  const tree = <OverlayProvider><NcbiView source={source} open={open} onReturn={onReturn} /></OverlayProvider>;
  if (!root) await mount(tree);
  else await settle(() => { renderer.updateContainerSync(tree, root!, null); renderer.flushSyncWork(); });
  await settle();
}
const hasNcbiCohort = () => container.all().some(node => node.props['data-testid'] === 'ncbi-source-cohort');
async function waitNcbi(predicate: () => boolean) {
  const deadline = performance.now() + 2000;
  while (!predicate() && performance.now() < deadline) await settle();
  expect(predicate()).toBe(true);
}

describe('mounted NCBI source cohort ownership (native host; no browser network/layout claim)', () => {
  it('draws the real raw-genome similarity preview and removes synthetic clock views when returning from an illustration', async () => {
    const fixture = ncbiSources(6), source = fixture.sources[0];
    const similarityCanvas = () => container.all().find(node => node.type === 'canvas'
      && node.props['aria-label'] === 'Mash and UPGMA similarity dendrogram of unaligned sequences');
    await showNcbi(source); await waitNcbi(() => !!similarityCanvas());
    expect(container.textContent).toContain('Mash/UPGMA similarity preview: 6 records');
    expect(similarityCanvas()!.draws).toBeGreaterThan(0);
    expect(container.textContent).not.toContain('Clock R²'); expect(container.textContent).not.toContain('dN/dS:');
    expect(container.all().some(node => node.type === 'button' && /Clock|Skyline/.test(node.textContent))).toBe(false);
    await domainClick('Show synthetic phylodynamics illustration'); await domainClick('⏱ Clock');
    expect(container.textContent).toContain('DEMO MODE');
    expect(container.all().some(node => node.type === 'canvas' && String(node.props['aria-label']).startsWith('Root-to-tip regression'))).toBe(true);
    await domainClick('Search real dated sequences'); await waitNcbi(() => !!similarityCanvas());
    expect(container.textContent).toContain('REAL DATA'); expect(container.textContent).not.toContain('DEMO MODE');
    expect(container.textContent).not.toContain('Clock R²');
    expect(container.all().some(node => node.type === 'canvas' && /molecular clock|Coalescent skyline/.test(String(node.props['aria-label'])))).toBe(false);
    resetNCBIRateLimit();
  });

  it('exports full source DNA and original dates through real controls into supported local input parsers', async () => {
    const fixture = ncbiSources(), source = fixture.sources[0];
    let returned = 0;
    await showNcbi(source, true, () => { returned++; }); await waitNcbi(hasNcbiCohort);
    expect(container.textContent).toContain('1 complete, accession-matched sequence records');
    expect(container.textContent).toContain('year precision');
    expect(container.textContent).toContain('All source records remain exportable');
    expect(container.textContent).not.toContain('Clock R²'); expect(container.textContent).not.toContain('dN/dS:');
    const blobs: Blob[] = [], filenames: string[] = [];
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL, createElement = document.createElement;
    URL.createObjectURL = blob => { if (!(blob instanceof Blob)) throw new Error('Expected a source Blob.'); blobs.push(blob); return 'blob:ncbi-native-fixture'; };
    URL.revokeObjectURL = noop;
    Object.assign(document, { body: { appendChild: noop }, createElement: (tag: string) => {
      if (tag !== 'a') return createElement(tag);
      const anchor = { href: '', download: '', click: noop, remove: noop };
      anchor.click = () => { filenames.push(anchor.download); }; return anchor;
    } });
    try {
      for (const label of ['Export complete FASTA for local tools', 'Export dates for local workbench',
        'Export source cohort JSON', 'Export original NCBI FASTA', 'Export full metadata TSV']) await domainClick(label);
      expect(filenames).toEqual(['ncbi-cohort-fasta.fasta', 'ncbi-cohort-dates.tsv', 'ncbi-cohort-json.json',
        'ncbi-cohort-original.fasta', 'ncbi-cohort-metadata.tsv']);
      const local = await importLocalGenomes({ name: filenames[0], text: await blobs[0].text() });
      expect(local.genomes[0].sequence).toBe(source.sequence);
      const dates = parseTemporalSampleTable(await blobs[1].text());
      expect(dates[0].id).toBe(source.accession); expect(dates[0].collectionDate).toBe('2024');
      const archive = JSON.parse(await blobs[2].text());
      expect(archive.records[0].sequenceLength).toBe(32004);
      expect(archive.records[0].metadata.collectionDate.raw).toBe('2024');
      expect(archive.records[0].metadata.collectionDate.precision).toBe('year');
      expect(archive.fasta.text).toBe(`>${source.accession} ${source.phage.name}\r\n${source.sequence}\r\n`);
      expect(await blobs[3].text()).toBe(archive.fasta.text);
      expect(await blobs[4].text()).toContain('year precision');
    } finally {
      URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl; document.createElement = createElement;
    }
    await domainClick('Return to local research workbench'); expect(returned).toBe(1);
    resetNCBIRateLimit();
  });

  it('hides old-source exports immediately, ignores retired responses and recovers from version mismatches', async () => {
    const fixture = ncbiSources(), [alpha, beta, retired] = fixture.sources;
    await showNcbi(alpha); await waitNcbi(hasNcbiCohort);
    fixture.hold(retired, 'fasta'); await showNcbi(retired);
    await waitNcbi(() => fixture.requests.some(request => request.source === retired.phage.name && request.stage === 'fasta'));
    expect(hasNcbiCohort()).toBe(false);
    expect(container.textContent).not.toContain(alpha.accession);
    await showNcbi(beta); await waitNcbi(hasNcbiCohort);
    fixture.release(); await settle();
    expect(container.textContent).toContain(beta.accession);
    expect(container.textContent).not.toContain(retired.accession);
    const oldRequest = fixture.requests.find(request => request.source === retired.phage.name && request.stage === 'fasta');
    expect(oldRequest?.signal?.aborted).toBe(true);
    fixture.mismatch(true); await domainClick('Search real dated sequences');
    await waitNcbi(() => container.textContent.includes('accession/version mismatch'));
    expect(hasNcbiCohort()).toBe(false);
    expect(container.all().some(node => node.type === 'button' && node.textContent.startsWith('Export '))).toBe(false);
    fixture.mismatch(false); await domainClick('Search real dated sequences'); await waitNcbi(hasNcbiCohort);
    expect(container.textContent).toContain(beta.accession);
    const beforeLimitEdit = fixture.requests.length;
    await settle(() => invoke(labelled('Maximum NCBI records'), 'onChange', { target: { value: '101' } }));
    expect(domainButton('Search real dated sequences').props.disabled).toBe(true);
    expect(container.textContent).toContain('Choose a whole number from 1 to 100 records');
    expect(hasNcbiCohort()).toBe(true); expect(fixture.requests.length).toBe(beforeLimitEdit);
    await settle(() => invoke(labelled('Maximum NCBI records'), 'onChange', { target: { value: '1' } }));
    expect(fixture.requests.length).toBe(beforeLimitEdit);
    fixture.hold(beta, 'fasta'); await domainClick('Search real dated sequences');
    await waitNcbi(() => fixture.requests.slice(beforeLimitEdit).some(request => request.stage === 'fasta'));
    expect(hasNcbiCohort()).toBe(false);
    expect(fixture.requests.slice(beforeLimitEdit).find(request => request.stage === 'search')?.limit).toBe('1');
    fixture.release(); await waitNcbi(hasNcbiCohort);
    resetNCBIRateLimit();
  });

  it('cancels close and explicit requests without late export resurrection and refuses private-name network searches', async () => {
    const fixture = ncbiSources(), [alpha, beta, retired] = fixture.sources;
    fixture.hold(alpha, 'fasta'); await showNcbi(alpha);
    await waitNcbi(() => fixture.requests.some(request => request.source === alpha.phage.name && request.stage === 'fasta'));
    await domainClick('Cancel NCBI work'); fixture.release(); await settle();
    expect(container.textContent).toContain('NCBI work cancelled'); expect(hasNcbiCohort()).toBe(false);
    fixture.hold(retired, 'summary'); await showNcbi(retired);
    await waitNcbi(() => fixture.requests.some(request => request.source === retired.phage.name && request.stage === 'summary'));
    await showNcbi(retired, false); fixture.release(); await settle();
    expect(fixture.requests.some(request => request.source === retired.phage.name && request.stage === 'fasta')).toBe(false);
    await showNcbi(beta); await waitNcbi(hasNcbiCohort); expect(container.textContent).toContain(beta.accession);
    const before = fixture.requests.length;
    const privateSource = { ...alpha, phage: { ...alpha.phage, name: 'PRIVATE-NAME-DO-NOT-SEND',
      localGenome: { contentId: 'private-fixture' } } as unknown as PhageFull };
    await showNcbi(privateSource); await settle();
    expect(container.textContent).toContain('Private imported genome names and sequences are not sent to NCBI');
    expect(hasNcbiCohort()).toBe(false); expect(fixture.requests.length).toBe(before);
    resetNCBIRateLimit();
  });
});

/** Runs the production worker entry function in this native process; browser
 * worker scheduling and visual layout are outside this harness's evidence. */
class NativeTemporalWorker implements TemporalWorker {
  onmessage: TemporalWorker['onmessage'] = null;
  onerror: TemporalWorker['onerror'] = null;
  onmessageerror: TemporalWorker['onmessageerror'] = null;
  postMessage(request: TemporalRequest) {
    void executeTemporalRequest(request, phase => this.onmessage?.({ data: { kind: 'progress', phase } } as MessageEvent))
      .then(value => this.onmessage?.({ data: { kind: 'result', value } } as MessageEvent))
      .catch(cause => this.onmessage?.({ data: { kind: 'error', message: cause instanceof Error ? cause.message : String(cause) } } as MessageEvent));
  }
  terminate() { this.onmessage = null; }
}
function SkylineSessionHarness({ session }: { session: TemporalSignalSession }): React.ReactElement {
  const state = React.useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  return <>{state.error && <p role="alert">{state.error}</p>}
    {state.accepted && <CoalescentSkylinePanel accepted={state.accepted} busy={state.busy} run={session.run}/>}</>;
}
async function nativeSkylineDataset() {
  const { dataset } = await executeTemporalRequest({ kind: 'example' });
  dataset.name = 'Hand-derived serial quartet';
  dataset.tree.newick = '((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;';
  dataset.samples = dataset.samples.map((sample, index) => ({ ...sample, collectionDate: 2000 + 2 * index }));
  return dataset;
}
const skylineForm = () => labelled('Conditional skyline settings');
const skylineConfirm = () => find(node => node.type === 'input' && node.props.type === 'checkbox');
const skylineGrouping = () => find(node => node.type === 'input' && node.props.type === 'number');

describe('mounted conditional skyline controls (native host; real worker operations)', () => {
  it('computes explicit groups, exports accepted settings, replays the child, and clears it when the clock parent changes', async () => {
    const session = new TemporalSignalSession(() => new NativeTemporalWorker()); session.activate();
    const dataset = await nativeSkylineDataset();
    expect(await session.run({ kind: 'date', dataset, options: {} })).toBe(true);
    await mount(<SkylineSessionHarness session={session}/>);
    await settle(() => invoke(skylineGrouping(), 'onChange', { target: { value: '2' } }));
    await settle(() => invoke(skylineConfirm(), 'onChange', { target: { checked: true } }));
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    const accepted = session.getSnapshot().accepted!;
    expect(accepted.skyline!.groups.map(group => group.populationScaleYears)).toEqual([6, 8]);
    expect(labelled('Conditional skyline estimates and lineage exposure').textContent).toContain('6.000000');
    expect(labelled('Conditional coalescent scale in calendar years').all().filter(node => node.props['data-skyline-group'])).toHaveLength(2);
    expect(container.textContent).toContain('Ne × generation time in years');
    expect(container.textContent).toContain('not empirical population-history evidence');
    await settle(() => invoke(skylineGrouping(), 'onChange', { target: { value: '127' } }));
    expect(container.textContent).toContain('Accepted grouping: 2 events per group');
    const blobs: Blob[] = [], filenames: string[] = [];
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL, createElement = document.createElement;
    URL.createObjectURL = blob => {
      if (!(blob instanceof Blob)) throw new Error('Expected the real exported Blob.');
      blobs.push(blob); return 'blob:native-skyline';
    };
    URL.revokeObjectURL = noop;
    Object.assign(document, { body: { appendChild: noop }, createElement: (tag: string) => {
      if (tag !== 'a') return createElement(tag);
      const anchor = { href: '', download: '', click: noop, remove: noop };
      anchor.click = () => { filenames.push(anchor.download); }; return anchor;
    } });
    try {
      await settle(() => invoke(find(node => node.type === 'button' && node.textContent === 'Export complete skyline experiment JSON'), 'onClick'));
      await settle(() => invoke(find(node => node.type === 'button' && node.textContent === 'Export skyline groups TSV'), 'onClick'));
      expect(filenames).toEqual(['conditional-coalescent-skyline.json', 'conditional-coalescent-skyline.tsv']);
      const json = await blobs[0].text(), exported = JSON.parse(json);
      expect(exported.resultId).toBe(accepted.skylineRecord!.resultId); expect(exported.parameters.eventsPerGroup).toBe(2);
      expect(exported.inputs[0].data.resultId).toBe(accepted.datingRecord!.resultId);
      const rows = (await blobs[1].text()).trim().split('\n').map(row => row.split('\t'));
      expect(rows.slice(1).map(row => row[7])).toEqual(['6', '8']);
      expect(rows[1][10]).toBe(accepted.datingRecord!.resultId); expect(rows[1][11]).toBe(exported.resultId);
      await settle(() => { void session.run({ kind: 'import', content: '\uFEFF' + json }); });
      expect(session.getSnapshot().accepted!.verified).toBe(true);
      expect(find(node => node.props['data-testid'] === 'coalescent-skyline-result').props['data-result-id']).toBe(exported.resultId);
    } finally {
      URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl; document.createElement = createElement;
    }
    await settle(() => { void session.run({ kind: 'date', dataset,
      options: { rateMode: 'fixed', fixedRate: .01, rateSource: 'Independent synthetic rate declaration' } }); });
    expect(session.getSnapshot().accepted!.datingRecord!.resultId).not.toBe(accepted.datingRecord!.resultId);
    expect(session.getSnapshot().accepted!.skylineRecord).toBeUndefined();
    expect(container.all().some(node => node.props['data-testid'] === 'coalescent-skyline-result')).toBe(false);
    expect(container.all().some(node => node.type === 'button' && node.textContent.startsWith('Export skyline'))).toBe(false);
  });

  it('shows zero-exposure groups as unavailable and blocks unresolved or rate-boundary parents', async () => {
    const dataset = await nativeSkylineDataset(); dataset.tree.newick = '((A:0,B:0)X:.01,C:0)R;';
    dataset.samples = dataset.samples.slice(0, 3).map(sample => ({ ...sample, collectionDate: sample.id === 'C' ? 2000 : 2001 }));
    const dated = await executeTemporalRequest({ kind: 'date', dataset, options: { rateMode: 'fixed', fixedRate: .01, rateSource: 'Synthetic exact rate' } });
    const accepted = await executeTemporalRequest(temporalSkylineRequest(dated, {}));
    let submissions = 0;
    const run = async () => { submissions++; return true; };
    await mount(<CoalescentSkylinePanel accepted={accepted} busy={false} run={run}/>);
    expect(labelled('Conditional skyline estimates and lineage exposure').all().filter(node => node.type === 'td'
      && node.textContent === 'Unavailable (zero exposure)')).toHaveLength(2);
    expect(container.textContent).toContain('No positive finite group estimate is available');
    expect(container.all().some(node => node.type === 'svg')).toBe(false);
    const boundary = await executeTemporalRequest({ kind: 'date', dataset: await nativeSkylineDataset(), options: { minimumRate: .02 } });
    await settle(() => { renderer.updateContainerSync(<CoalescentSkylinePanel accepted={boundary} busy={false} run={run}/>, root!, null); renderer.flushSyncWork(); });
    expect(find(node => node.type === 'fieldset').props.disabled).toBe(true);
    await settle(() => invoke(skylineConfirm(), 'onChange', { target: { checked: true } }));
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toBe(0);
    expect(container.all().some(node => node.props['data-testid'] === 'coalescent-skyline-result')).toBe(false);
  });

  it('handles serialization and deferred transport failures without changing accepted estimates and permits retry', async () => {
    const dated = await executeTemporalRequest({ kind: 'date', dataset: await nativeSkylineDataset(), options: {} });
    const accepted = await executeTemporalRequest(temporalSkylineRequest(dated, {}));
    const corrupt = { ...accepted, datingRecord: { ...accepted.datingRecord!, parameters: { ...accepted.datingRecord!.parameters, invalid: NaN } } };
    const submissions: TemporalRequest[] = [];
    let rejectRun: (cause: unknown) => void = () => { throw new Error('No request pending.'); };
    const run = async (request: TemporalRequest) => {
      submissions.push(request);
      if (submissions.length === 1) await new Promise<void>((_resolve, reject) => { rejectRun = reject; });
      return true;
    };
    await mount(<CoalescentSkylinePanel accepted={corrupt} busy={false} run={run}/>);
    await settle(() => invoke(skylineConfirm(), 'onChange', { target: { checked: true } }));
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    expect(find(node => node.props.role === 'alert').textContent).toContain('finite numbers and plain JSON values');
    expect(submissions).toHaveLength(0);
    const table = labelled('Conditional skyline estimates and lineage exposure').textContent;
    await settle(() => { renderer.updateContainerSync(<CoalescentSkylinePanel accepted={accepted} busy={false} run={run}/>, root!, null); renderer.flushSyncWork(); });
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    await settle(() => rejectRun(new Error('Skyline transport disconnected.')));
    expect(find(node => node.props.role === 'alert').textContent).toBe('Skyline transport disconnected.');
    expect(labelled('Conditional skyline estimates and lineage exposure').textContent).toBe(table);
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(2);
    expect(container.all().some(node => node.props.role === 'alert')).toBe(false);
    expect(find(node => node.props['data-testid'] === 'coalescent-skyline-result').props['data-result-id']).toBe(accepted.skylineRecord!.resultId);
    await settle(() => { renderer.updateContainerSync(<CoalescentSkylinePanel accepted={accepted} busy run={run}/>, root!, null); renderer.flushSyncWork(); });
    await settle(() => invoke(skylineForm(), 'onSubmit', { preventDefault: noop }));
    expect(submissions).toHaveLength(2);
  });
});
