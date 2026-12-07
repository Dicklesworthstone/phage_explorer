import React, { act, createContext } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { importLocalGenomes } from '../../../../core/src/genome-import';
import { prepareProteinCoordinateInput, parseProteinAlignmentFasta } from '../../../../core/src/protein-reference';
import type { ProteinSuperpositionInput } from '../../../../core/src/analysis/protein-superposition';
import type { PhageFull } from '../../../../core/src/types';
import { ProteinEvidencePanel } from './ProteinEvidencePanel';
import { usePhageStore } from '../../store';
import { useLocalGenomes } from '../../db/local-genomes';
import { executeProteinEvidenceRequest, type ProteinEvidenceRequest, type ProteinEvidenceMessage,
  type ProteinEvidenceWorker, type ProteinCdsRepository } from '../../workers/ProteinEvidenceSession';

type Props = Record<string, unknown>;
const noop = () => {};
/** Actual mounted React controls and refs, with a native text/element host.
 * Numerical responses use the production pipeline. This is not pixel/browser QA.
 */
class HostNode {
  children: HostNode[] = [];
  parent: HostNode | null = null;
  constructor(public type: string, public props: Props = {}, public text = '') {}
  append(child: HostNode) { child.parent?.remove(child); child.parent = this; this.children.push(child); }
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
  isPrimaryRenderer: true, rendererVersion: '1', rendererPackageName: 'phage-explorer-native-protein-test',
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
class PipelineWorker implements ProteinEvidenceWorker {
  onmessage: ProteinEvidenceWorker['onmessage'] = null;
  onerror: ProteinEvidenceWorker['onerror'] = null;
  onmessageerror: ProteinEvidenceWorker['onmessageerror'] = null;
  terminated = false;
  postMessage(request: ProteinEvidenceRequest) {
    requests.push(structuredClone(request));
    const reply = this.onmessage;
    // Capture the handler to deliberately exercise late in-flight replies too.
    void executeProteinEvidenceRequest(structuredClone(request)).then(result => {
      reply?.({ data: result } as MessageEvent<ProteinEvidenceMessage>);
    }, cause => reply?.({ data: { kind: 'error', message: String(cause) } } as MessageEvent<ProteinEvidenceMessage>));
  }
  terminate() { this.terminated = true; }
}
let container: HostNode, root: ReturnType<typeof renderer.createContainer> | undefined, errors: unknown[];
let requests: ProteinEvidenceRequest[], navigated: number;
let downloads: Array<{ name: string; blob: Blob }>;
const originals: Array<{ owner: object; key: string; descriptor?: PropertyDescriptor }> = [];
function replace(owner: object, key: string, value: unknown) {
  originals.push({ owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) });
  Object.defineProperty(owner, key, { configurable: true, writable: true, value });
}
async function settle(action: () => void = noop) {
  await act(async () => { renderer.flushSyncFromReconciler(action); await new Promise(done => setTimeout(done, 10)); });
  if (errors.length) throw errors[0];
}
async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) { if (predicate()) return; await settle(); }
  throw new Error('Mounted protein workbench did not reach expected state: ' + container.textContent.slice(-1500));
}
async function render(phage: PhageFull, repository: ProteinCdsRepository) {
  if (!root) {
    const fail = (error: unknown) => errors.push(error);
    root = renderer.createContainer(container, ConcurrentRoot, null, false, null, '', fail, fail, fail, noop, null);
  }
  await settle(() => {
    usePhageStore.setState({ currentPhage: phage, selectedGeneId: 1 });
    renderer.updateContainerSync(<ProteinEvidencePanel repository={repository} phage={phage} selectedGeneId={1}
      inputs={null} onSelectGene={noop} onNavigateToGenome={() => { navigated++; }} />, root!, null);
    renderer.flushSyncWork();
  });
}
function find(predicate: (node: HostNode) => boolean) {
  const node = container.all().find(predicate);
  if (!node) throw new Error('Missing protein control; text: ' + container.textContent.slice(-1800));
  return node;
}
function labelled(label: string) { return find(node => node.props['aria-label'] === label); }
function button(label: string) { return find(node => node.type === 'button' && node.textContent === label); }
function invoke(node: HostNode, name: string, event: unknown = {}) {
  for (let parent: HostNode | null = node; parent; parent = parent.parent) {
    if (parent.props.disabled) throw new Error('Tried to invoke a disabled control: ' + node.textContent);
  }
  const handler = node.props[name]; if (typeof handler !== 'function') throw new Error('Missing actual handler ' + name);
  handler(event);
}
async function value(label: string, value: string) { await settle(() => invoke(labelled(label), 'onChange', { target: { value } })); }
async function file(label: string, content: string, name: string) {
  await settle(() => invoke(labelled(label), 'onChange', { currentTarget: { files: [new File([content], name)], value: name } }));
}
const sourceText = '\uFEFFLOCUS       PRIVATE 14 bp DNA circular\r\nACCESSION   PRIVATE\r\nVERSION     PRIVATE.1\r\n' +
  'FEATURES             Location/Qualifiers\r\n     CDS             join(1..3,8..14)\r\n' +
  '                     /codon_start=2\r\n                     /transl_table=15\r\n                     /translation="MQ"\r\n' +
  'ORIGIN\r\n        1 aatccccgtagtaa\r\n//\r\n';
const cif = '\uFEFFdata_local\r\nloop_\r\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
  'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z',
  'occupancy','pdbx_PDB_model_num'].map(name => '_atom_site.' + name).join('\r\n') + '\r\n' +
  'ATOM C CA . MET A 1 Z 73 ? 0 0 0 1 1\r\nATOM C CA . GLN A 2 Z 74 A 3 4 0 1 1\r\n#\r\n';
async function setup(text = sourceText) {
  const { genomes } = await importLocalGenomes({ name: 'original-private.gb', text });
  useLocalGenomes.setState({ genomes });
  const genome = genomes[0], repository = { getFullGenomeLength: async () => genome.sequence.length,
    getSequenceWindow: async () => genome.sequence };
  await render(genome.phage, repository);
  return { genome, repository };
}
async function prepareSelected() {
  await value('Coordinate protein source', 'genomic'); await file('Local mmCIF file', cif, 'private.cif');
  await value('mmCIF label chain ID', 'A');
}
const hasResults = () => container.all().some(node => node.props['aria-label'] === 'Local mmCIF geometry results');
async function analyzeSelected(surface = false) {
  await prepareSelected(); await settle(() => invoke(button('Review local mmCIF mapping'), 'onClick'));
  await waitFor(() => container.textContent.includes('Validated local mapping:'));
  await value('Local minimum sequence separation', '1');
  if (surface) await settle(() => invoke(labelled('Calculate solvent-accessible surface area'), 'onChange', { target: { checked: true } }));
  await settle(() => invoke(button('Analyze local mmCIF geometry'), 'onClick')); await waitFor(hasResults);
}

beforeEach(() => {
  errors = []; requests = []; downloads = []; navigated = 0; container = new HostNode('root');
  const blobs = new Map<string, Blob>(); let next = 0;
  replace(globalThis, 'window', new EventTarget());
  replace(globalThis, 'Worker', PipelineWorker); replace(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  replace(URL, 'createObjectURL', (blob: Blob) => { const url = 'blob:native-protein-' + ++next; blobs.set(url, blob); return url; });
  replace(URL, 'revokeObjectURL', (url: string) => { blobs.delete(url); });
  replace(globalThis, 'document', { createElement: () => {
    const anchor = { href: '', download: '', click: noop };
    anchor.click = () => { const blob = blobs.get(anchor.href); if (!blob) throw new Error('Unknown download URL'); downloads.push({ name: anchor.download, blob }); };
    return anchor;
  } });
  usePhageStore.getState().reset(); usePhageStore.setState({ scrollPosition: 6, viewMode: 'aa' });
  useLocalGenomes.setState({ genomes: [], requestedId: null });
});
afterEach(async () => {
  if (root) await act(() => { renderer.updateContainerSync(null, root!, null); renderer.flushSyncWork(); });
  root = undefined;
  usePhageStore.getState().reset(); useLocalGenomes.setState({ genomes: [], requestedId: null });
  for (const { owner, key, descriptor } of originals.reverse()) {
    if (descriptor) Object.defineProperty(owner, key, descriptor); else Reflect.deleteProperty(owner, key);
  }
  originals.length = 0;
});

describe('mounted selected CDS → local coordinates → genomic navigation', () => {
  it('reviews and computes real selected CDS geometry/SASA, exports original sources and codons, replays and navigates', async () => {
    await setup(); await analyzeSelected(true);
    const results = labelled('Local mmCIF geometry results').textContent;
    expect(results).toContain('Translation table 15; codon_start 2'); expect(results).toContain('ATG');
    expect(results).toContain('2–3 (+); 8–8 (+)'); expect(results).toContain('Solvent-accessible and buried surface area');
    await settle(() => invoke(button('Export local coordinate experiment JSON'), 'onClick'));
    await settle(() => invoke(button('Export local coordinate residue TSV'), 'onClick'));
    const json = await downloads[0].blob.text(), record = JSON.parse(json), input = record.inputs[0].data;
    expect(input.genomicCds.input.text).toBe(sourceText); expect(input.structure.content).toBe(cif);
    expect(record.method.version).toBe('5'); expect(record.fields.geometry.value.contacts[0].distanceAngstrom).toBe(5);
    expect(record.fields.geometry.value.surface.complexSasaAngstrom2).toBeGreaterThan(100);
    expect(await downloads[1].blob.text()).toContain('genomic_segments_0based_half_open_transcript_order');
    await file('Replay local coordinate experiment JSON', json, 'saved.json');
    await waitFor(() => labelled('Local mmCIF geometry results').textContent.includes('Fresh replay verified.'));
    await settle(() => invoke(labelled('Go to genomic codon 1'), 'onClick')); await waitFor(() => navigated === 1);
    expect(usePhageStore.getState().scrollPosition).toBe(1); expect(usePhageStore.getState().viewMode).toBe('dna');
    expect(requests.map(request => request.kind)).toEqual(['inspect-coordinates', 'analyze-coordinates', 'replay-coordinates']);
  });

  it('retires navigation and exports immediately on same-ID repository replacement, even after a late complete read', async () => {
    const { genome, repository } = await setup(); await analyzeSelected();
    let finish!: (sequence: string) => void;
    repository.getSequenceWindow = () => new Promise(done => { finish = done; });
    await settle(() => invoke(labelled('Go to genomic codon 1'), 'onClick'));
    expect(container.textContent).toContain('Verifying the current genomic source before navigation');
    await render({ ...genome.phage }, { ...repository, getSequenceWindow: async () => genome.sequence });
    expect(hasResults()).toBe(false); expect(container.textContent).not.toContain('Export local coordinate experiment JSON');
    await settle(() => finish(genome.sequence));
    expect(usePhageStore.getState().scrollPosition).toBe(6); expect(navigated).toBe(0); expect(hasResults()).toBe(false);
  });

  it('cannot load a previous source after a same-ID source swap, and accepts the new exact source on a fresh review', async () => {
    const { genome, repository } = await setup(); await prepareSelected();
    let finish!: (sequence: string) => void;
    repository.getSequenceWindow = () => new Promise(done => { finish = done; });
    await settle(() => invoke(button('Review local mmCIF mapping'), 'onClick'));
    const replacement = (await importLocalGenomes({ name: 'replacement.gb', text: sourceText.replace('aatccccgtagtaa', 'aatacccgtagtaa') })).genomes[0];
    replacement.phage.id = genome.phage.id;
    useLocalGenomes.setState({ genomes: [replacement] });
    await render(replacement.phage, { getFullGenomeLength: async () => replacement.sequence.length, getSequenceWindow: async () => replacement.sequence });
    await settle(() => finish(genome.sequence));
    expect(requests.length).toBe(0); expect(hasResults()).toBe(false); expect(container.textContent).not.toContain('Validated local mapping:');
    await settle(() => invoke(button('Review local mmCIF mapping'), 'onClick'));
    await waitFor(() => container.textContent.includes('Validated local mapping:'));
    expect(requests[0].kind).toBe('inspect-coordinates');
    if (requests[0].kind !== 'inspect-coordinates') throw new Error('Expected mapping inspection');
    expect(requests[0].input.genomicCds!.contentId).toBe(replacement.phage.localGenome!.contentId);
    expect(requests[0].input.genomicCds!.input.name).toBe('replacement.gb');
  });

  it('shows partial-translation errors, supports cancellation and refuses changed bases during navigation', async () => {
    let current = await setup(sourceText.replace('join(1..3', 'join(<1..3')); await prepareSelected();
    await settle(() => invoke(button('Review local mmCIF mapping'), 'onClick'));
    await waitFor(() => container.all().some(node => node.props.role === 'alert' && node.textContent.includes('partial')));
    expect(hasResults()).toBe(false); expect(requests.length).toBe(0);
    current = await setup(); await prepareSelected();
    let finish!: (sequence: string) => void;
    current.repository.getSequenceWindow = () => new Promise(done => { finish = done; });
    await settle(() => invoke(button('Review local mmCIF mapping'), 'onClick'));
    await settle(() => invoke(button('Cancel local coordinate analysis'), 'onClick'));
    await settle(() => finish(current.genome.sequence)); expect(hasResults()).toBe(false); expect(requests.length).toBe(0);
    current.repository.getSequenceWindow = async () => current.genome.sequence;
    await analyzeSelected();
    current.repository.getSequenceWindow = async () => 'C' + current.genome.sequence.slice(1);
    await settle(() => invoke(labelled('Go to genomic codon 1'), 'onClick'));
    await waitFor(() => container.textContent.includes('active genome bases or selected annotation differ'));
    expect(usePhageStore.getState().scrollPosition).toBe(6); expect(navigated).toBe(0);
  });

  it('navigates the transcript-first base of a reverse joined codon after rechecking the exact source', async () => {
    await setup(sourceText.replace('join(1..3,8..14)', 'complement(join(1..7,12..14))').replace('aatccccgtagtaa', 'ttactacggggatt'));
    await analyzeSelected();
    expect(labelled('Local mmCIF geometry results').textContent).toContain('12–13 (-); 7–7 (-)');
    await settle(() => invoke(labelled('Go to genomic codon 1'), 'onClick')); await waitFor(() => navigated === 1);
    expect(usePhageStore.getState().scrollPosition).toBe(12); expect(usePhageStore.getState().viewMode).toBe('dna');
  });
});

function comparisonDocument(): ProteinSuperpositionInput {
  const header = 'data_comparison\nloop_\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
    'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z','occupancy','pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n';
  const make = (id: string, points: number[][]) => prepareProteinCoordinateInput(header + points.map((p, i) =>
    'ATOM C CA . ALA A ' + (i + 1) + ' Z ' + (i - 2) + ' ? ' + p.join(' ') + ' 1 1').join('\n') + '\n#\n',
    '>' + id + '\nAAAA', id + '.cif', { labelAsymId: 'A', proteinStart: 1 });
  return { format: 'phage-explorer-protein-superposition', version: 1, name: 'Anchor subset comparison',
    reference: make('reference', [[0,0,0],[3,0,0],[0,4,0],[2,2,2]]), mobile: make('mobile', [[10,-5,7],[10,-2,7],[6,-5,7],[8,-3,17]]),
    alignment: { input: parseProteinAlignmentFasta('>reference\nAAAA\n>mobile\nAAAA', 'comparison.faa'), referenceProteinId: 'reference', mobileProteinId: 'mobile' } };
}
const hasComparison = () => container.all().some(node => node.props['aria-label'] === 'Protein superposition results');

describe('mounted two-structure comparison workflow', () => {
  it('imports two exact coordinate sources and their alignment, fits anchors, exports every displacement and replays', async () => {
    await setup(); const input = comparisonDocument();
    await file('Reference coordinate input JSON', JSON.stringify(input.reference), 'reference.json');
    await file('Mobile coordinate input JSON', JSON.stringify(input.mobile), 'mobile.json');
    await file('Comparison aligned protein FASTA', '>reference\nAAAA\n>mobile\nAAAA', 'comparison.faa');
    await value('Reference alignment row ID', 'reference'); await value('Mobile alignment row ID', 'mobile');
    await value('Comparison name', 'Anchor subset comparison'); await value('Comparison alignment source', 'Supplied conformational correspondence');
    await settle(() => invoke(button('Review structure comparison mappings'), 'onClick'));
    await waitFor(() => container.textContent.includes('Validated comparison Anchor subset comparison'));
    await settle(() => invoke(button('Export prepared superposition input JSON'), 'onClick'));
    const prepared = JSON.parse(await downloads[0].blob.text());
    expect(prepared.reference.structure.content).toBe(input.reference.structure.content);
    expect(prepared.mobile.structure.content).toBe(input.mobile.structure.content);
    await value('Fit alignment columns', '1,2,3');
    await settle(() => invoke(button('Compare supplied protein structures'), 'onClick')); await waitFor(hasComparison);
    expect(labelled('Protein superposition results').textContent).toContain('All-matched RMSD (Å)');
    await settle(() => { invoke(button('Export superposition experiment JSON'), 'onClick'); invoke(button('Export superposition residue TSV'), 'onClick'); });
    const content = await downloads[1].blob.text(), record = JSON.parse(content), result = record.fields.comparison.value;
    expect(result.fitRmsdAngstrom).toBeLessThan(1e-12); expect(result.matchedRmsdAngstrom).toBeCloseTo(4, 11);
    expect(result.residues[3].fitSelected).toBe(false); expect(result.residues[3].displacementAngstrom).toBeCloseTo(8, 11);
    expect(record.inputs[0].data.alignment.input.source.description).toBe('Supplied conformational correspondence');
    expect(await downloads[2].blob.text()).toContain('displacement_angstrom');
    await file('Replay superposition experiment JSON', content, 'saved-comparison.json');
    await waitFor(() => labelled('Protein superposition results').textContent.includes('Fresh replay verified.'));
    expect(labelled('Fit alignment columns').props.value).toBe('1,2,3');
    expect(requests.map(request => request.kind)).toEqual(['inspect-superposition','analyze-superposition','replay-superposition']);
  });

  it('retires exports when anchors or the view source change, and displays an unavailable underconstrained fit', async () => {
    const { genome, repository } = await setup();
    await file('Load prepared superposition input JSON', JSON.stringify(comparisonDocument()), 'prepared.json');
    await waitFor(() => container.textContent.includes('Validated comparison Anchor subset comparison'));
    await settle(() => invoke(button('Compare supplied protein structures'), 'onClick')); await waitFor(hasComparison);
    await value('Fit alignment columns', '1,2');
    expect(hasComparison()).toBe(false); expect(container.textContent).not.toContain('Export superposition experiment JSON');
    await settle(() => invoke(button('Compare supplied protein structures'), 'onClick')); await waitFor(hasComparison);
    expect(labelled('Protein superposition results').textContent).toContain('At least three paired observed C-alpha atoms');
    expect(labelled('Protein superposition results').textContent).toContain('unavailable');
    await render({ ...genome.phage }, { ...repository });
    expect(hasComparison()).toBe(false); expect(container.textContent).not.toContain('Validated comparison Anchor subset comparison');
  });
});
