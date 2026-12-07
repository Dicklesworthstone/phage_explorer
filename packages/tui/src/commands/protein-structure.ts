/** Database-free mapped protein-reference inspection, structural evidence and verified replay. */
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { basename, resolve } from 'node:path';
import { lstat, writeFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { parseProteinReferenceBundle, prepareProteinCoordinateInput, parseProteinCoordinates, PROTEIN_COORDINATE_LIMITS,
  parseProteinAlignmentFasta, PROTEIN_ALIGNMENT_LIMITS, validateProteinCoordinateCds, type ProteinCoordinateInput, type ProteinAlignmentInput } from '../../../core/src/protein-reference';
import {
  createProteinStructureExperiment, replayProteinStructureExperiment,
  exportProteinStructureTsv, createProteinCoordinateExperiment, replayProteinCoordinateExperiment, exportProteinCoordinateTsv,
  PROTEIN_COORDINATE_METHOD, type ProteinStructureOptions,
} from '../../../core/src/analysis/tail-fiber-structure';
import { createProteinSuperpositionExperiment, replayProteinSuperpositionExperiment, exportProteinSuperpositionTsv,
  validateProteinSuperpositionInput, PROTEIN_SUPERPOSITION_METHOD, PROTEIN_SUPERPOSITION_LIMITS,
  type ProteinSuperpositionOptions } from '../../../core/src/analysis/protein-superposition';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { readAbundanceFile, readAbundanceStdin } from './abundance';

const RECORD_LIMIT = 10 * 1024 * 1024;

export const PROTEIN_STRUCTURE_HELP = `Mapped protein reference evidence (local files only; no catalog/network required)

  phage-explorer protein-structure prepare STRUCTURE_CIF --sequence PROTEIN_FASTA --chain LABEL --protein-start N
  phage-explorer protein-structure prepare-comparison REFERENCE_JSON --mobile MOBILE_JSON --alignment FASTA --reference-row ID --mobile-row ID
  phage-explorer protein-structure inspect INPUT_JSON
  phage-explorer protein-structure analyze INPUT_JSON [settings]
  phage-explorer protein-structure compare COMPARISON_JSON [--fit-columns 1,2,3,4]
  phage-explorer protein-structure replay SAVED_ANALYSIS

Prepare settings (standalone local mmCIF; no complex/embedding metadata needed):
  --sequence FILE          exactly one canonical protein FASTA record
  --chain LABEL            explicit mmCIF label_asym_id
  --protein-start N        protein position corresponding to label_seq_id 1
  --model N                explicit model number (default 1)
  --alt-location ID        explicit conformer; required for ambiguous selected atoms
  --source DESCRIPTION    source attribution (defaults to the mmCIF filename)
  --citation REFERENCE    optional publication, model or notebook reference
  --demo                   mark the supplied coordinates as a teaching demonstration
  --alignment FILE         optional already aligned protein FASTA (2–256 rows)
  --alignment-target ID    explicit MSA row whose ungapped sequence equals the full protein
  --alignment-source TEXT  separate MSA attribution (defaults to the alignment filename)
  --alignment-citation REF optional MSA publication or notebook reference
  --alignment-demo         mark the supplied MSA as a teaching demonstration
  --partners FILE          optional JSON array of 1–8 explicit same-file partner mappings

Analyze settings:
  --protein ID              protein ID from the reference snapshot
  --chain LABEL|none        explicit label chain, or none for alignment-only evidence
  --scope chain|assembly    within-chain only or compare supplied assembly partners
  --cutoff ANGSTROM         inclusive C-alpha contact cutoff (>0, <=30; default 8)
  --separation RESIDUES     minimum within-chain sequence separation (1..10000; default 3)
  --surface                calculate solvent-accessible area from supplied heavy atoms
  --probe-radius ANGSTROM  solvent probe radius (0..5; default 1.4; requires --surface)
  --surface-points N       sphere samples per atom (60..9600; default 960; requires --surface)

Structure comparison:
  prepare-comparison uses two prepared coordinate inputs and one attributed aligned
  protein FASTA. --reference-row and --mobile-row explicitly select the exact full
  protein sequences; --alignment-source, --alignment-citation and --alignment-demo
  describe this alignment. Both coordinate files retain their own source and mappings.
  compare fits a proper unit-scale rigid transform from mobile to reference.
  --fit-columns LIST       comma-separated one-based alignment columns (default all
                           pairs with two observed C-alpha atoms)
  Output is json or residues TSV. Selected missing atoms, collinear anchors or a
  nonunique rotation produce an unavailable fit with explicit coverage. RMSD over
  fit anchors and all matched pairs use the same transform. No reflection, scaling,
  automatic alignment or outlier trimming is applied. replay verifies comparisons too.

Common options:
  --format json|residues|contacts|surface   analyze/replay output (default json)
  --output NEW_FILE                 write a new file; existing files are never replaced
  -                                 read the single input from stdin

prepare validates a local mmCIF chain against its explicitly mapped protein and emits
portable input JSON. inspect validates either this local input or the complete
versioned reference snapshot without running geometry. analyze computes observed alignment diversity and
C-alpha proximity using the same producer as the browser. Local mmCIF inputs use
one query chain and optional explicitly mapped partners in the same original file/model.
With partners, the default scope includes query-to-partner pairs; --scope chain
restricts calculations to the query. No partner-to-partner pairs are evaluated.
Each --partners JSON entry has protein {id, description, sequence}, labelAsymId,
proteinStart and alternateLocation (null for unambiguous atoms). Partner files
cannot change the parent model, mmCIF content or coordinate frame. replay recomputes every
field and rejects changed source bytes, settings or results. Residue/contact TSV
exports retain source identity and coordinate conventions.
An attached alignment supplies observed diversity at exact protein positions, including
positions without coordinates. Gaps and unknowns remain missing observations; it
does not establish biological homology or a genomic CDS identity.

--surface requires prepared local mmCIF input. It measures the selected query chain
and, with assembly scope, the explicitly mapped partner group. The record retains
isolated and complex solvent-accessible surface areas (SASA), total buried SASA,
half that total as interface area, and per-residue heavy-atom coverage. Missing
atoms are reported, never reconstructed. Probe radius and sampling resolution are
saved and replayed. Area calculations have separate bounded atom and work limits.

Checksums identify content; they do not authenticate sources. C-alpha proximity is
not docking energy, affinity, SASA, mutation effect or host range. Calculated surface
area does not establish affinity, mutation effects or a biological assembly. Missing residues,
atoms, chains and assembly copies are never invented.
`;

export type ProteinStructureOperation = 'prepare' | 'prepare-comparison' | 'inspect' | 'analyze' | 'compare' | 'replay';
interface CoordinatePreparation {
  sequence: string; labelAsymId: string; proteinStart: number; model: number; alternateLocation: string | null;
  source: ProteinCoordinateInput['source'];
  alignment?: { file: string; proteinId: string; source: ProteinAlignmentInput['source'] };
  partners?: string;
}
interface ComparisonPreparation {
  mobile: string; alignment: string; referenceProteinId: string; mobileProteinId: string;
  source: ProteinAlignmentInput['source'];
}
export interface ProteinStructureCommand {
  operation: ProteinStructureOperation; input: string; output?: string;
  format: 'json' | 'residues' | 'contacts' | 'surface'; options: ProteinStructureOptions; preparation?: CoordinatePreparation;
  comparisonOptions?: ProteinSuperpositionOptions; comparisonPreparation?: ComparisonPreparation;
}
export interface ProteinStructureJob {
  operation: ProteinStructureOperation; input: { name: string; text: string }; options?: ProteinStructureOptions;
  preparation?: Omit<CoordinatePreparation, 'sequence' | 'alignment' | 'partners'> & { proteinFasta: string;
    partners?: ProteinCoordinateInput['partners'];
    alignment?: { fasta: string; name: string; proteinId: string; source: ProteinAlignmentInput['source'] } };
  comparisonOptions?: ProteinSuperpositionOptions;
  comparisonPreparation?: Omit<ComparisonPreparation, 'mobile' | 'alignment'> & { mobileText: string; alignmentText: string; alignmentName: string };
}
export interface ProteinStructureJobResult {
  content: string; residues: string | null; contacts: string | null; identity: string | null; verified: boolean;
  surface?: string;
}
export type ProteinStructureJobMessage =
  | { kind: 'progress'; message: string }
  | { kind: 'result'; result: ProteinStructureJobResult }
  | { kind: 'error'; message: string };
export interface ProteinStructureCommandIO {
  stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal;
  execute?: typeof runProteinStructureJob;
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Protein structure operation cancelled.','AbortError');
}
function requireText(value: unknown, limit: number, label: string): asserts value is string {
  if (typeof value !== 'string' || new TextEncoder().encode(value).length > limit) throw new Error(label + ' exceeds its byte limit.');
}
export async function executeProteinStructureJob(job: ProteinStructureJob,
  progress: (message: string) => void = () => {}): Promise<ProteinStructureJobResult> {
  if (!job || !['prepare','prepare-comparison','inspect','analyze','compare','replay'].includes(job.operation) || !job.input || typeof job.input.name !== 'string') {
    throw new Error('Unsupported protein structure job.');
  }
  requireText(job.input.text,job.operation === 'replay' ? RECORD_LIMIT : ['compare','inspect'].includes(job.operation)
    ? PROTEIN_SUPERPOSITION_LIMITS.inputBytes : PROTEIN_COORDINATE_LIMITS.bytes,'Protein input');
  if (job.comparisonOptions && job.operation !== 'compare') throw new Error('Fit settings apply only to compare; replay retains its saved settings.');
  if (job.comparisonPreparation && job.operation !== 'prepare-comparison') throw new Error('Comparison source files apply only to prepare-comparison.');
  if (job.operation === 'prepare-comparison') {
    if (!job.comparisonPreparation || job.preparation || job.options && Object.keys(job.options).length) throw new Error('prepare-comparison requires two coordinate inputs, an alignment and explicit row IDs without geometry settings.');
    const preparation = job.comparisonPreparation;
    requireText(preparation.mobileText, PROTEIN_COORDINATE_LIMITS.bytes, 'Mobile coordinate input');
    requireText(preparation.alignmentText, PROTEIN_ALIGNMENT_LIMITS.bytes, 'Comparison alignment');
    progress('Validating both coordinate inputs and their exact supplied alignment correspondence');
    const input = validateProteinSuperpositionInput({ format: 'phage-explorer-protein-superposition', version: 1,
      name: job.input.name + ' structural comparison', reference: JSON.parse(job.input.text.replace(/^\uFEFF/, '')),
      mobile: JSON.parse(preparation.mobileText.replace(/^\uFEFF/, '')), alignment: {
        input: parseProteinAlignmentFasta(preparation.alignmentText, preparation.alignmentName, preparation.source),
        referenceProteinId: preparation.referenceProteinId, mobileProteinId: preparation.mobileProteinId } });
    parseProteinCoordinates(input.reference); parseProteinCoordinates(input.mobile);
    await validateProteinCoordinateCds(input.reference); await validateProteinCoordinateCds(input.mobile);
    const content = JSON.stringify(input, null, 2); requireText(content, PROTEIN_SUPERPOSITION_LIMITS.inputBytes, 'Prepared comparison');
    return { content, residues: null, contacts: null, identity: null, verified: false };
  }
  if (job.operation === 'prepare') {
    if (!job.preparation || job.options && Object.keys(job.options).length) throw new Error('prepare requires one protein FASTA and explicit mapping, without analysis settings.');
    const { proteinFasta, source, alignment, partners, ...mapping } = job.preparation;
    progress('Validating supplied mmCIF chain, model and explicit protein mapping');
    const attached = alignment ? { proteinId: alignment.proteinId,
      input: parseProteinAlignmentFasta(alignment.fasta, alignment.name, alignment.source) } : undefined;
    const input = prepareProteinCoordinateInput(job.input.text, proteinFasta, job.input.name, mapping, source, attached, partners);
    parseProteinCoordinates(input);
    return { content:JSON.stringify(input,null,2),residues:null,contacts:null,identity:null,verified:false };
  }
  if (job.preparation) throw new Error('Coordinate preparation settings apply only to prepare.');
  const content = job.input.text.replace(/^\uFEFF/, '');
  if (job.operation === 'replay') {
    if (job.options && Object.keys(job.options).length) throw new Error('Replay cannot override saved protein structure settings.');
    progress('Recomputing saved protein evidence');
    if (JSON.parse(content)?.method?.id === PROTEIN_SUPERPOSITION_METHOD.id) {
      const experiment = await replayProteinSuperpositionExperiment(content);
      return { content: serializeAnalysisRecord(experiment.record), residues: exportProteinSuperpositionTsv(experiment.record),
        contacts: null, identity: experiment.record.resultId, verified: true };
    }
    if (JSON.parse(content)?.method?.id === PROTEIN_COORDINATE_METHOD.id) {
      const experiment=await replayProteinCoordinateExperiment(content);
      return {content:serializeAnalysisRecord(experiment.record),residues:exportProteinCoordinateTsv(experiment.record,'residues'),
        contacts:exportProteinCoordinateTsv(experiment.record,'contacts'),identity:experiment.record.resultId,verified:true,
        ...(experiment.result.surface ? {surface:exportProteinCoordinateTsv(experiment.record,'surface')} : {})};
    }
    const experiment=await replayProteinStructureExperiment(content);
    return {content:serializeAnalysisRecord(experiment.record),residues:exportProteinStructureTsv(experiment.record,'residues'),
      contacts:exportProteinStructureTsv(experiment.record,'contacts'),identity:experiment.record.resultId,verified:true};
  }
  const value: unknown = JSON.parse(content);
  if (job.operation === 'compare' || (value as { format?: unknown } | null)?.format === 'phage-explorer-protein-superposition') {
    if (job.operation !== 'compare' && job.operation !== 'inspect' || job.options && Object.keys(job.options).length) throw new Error('Use compare for a prepared structural comparison, without contact/surface settings.');
    const input = validateProteinSuperpositionInput(value);
    if (job.operation === 'inspect') {
      parseProteinCoordinates(input.reference); parseProteinCoordinates(input.mobile);
      await validateProteinCoordinateCds(input.reference); await validateProteinCoordinateCds(input.mobile);
      return { content: JSON.stringify(input, null, 2), residues: null, contacts: null, identity: null, verified: false };
    }
    progress('Fitting the explicit aligned C-alpha subset and measuring every matched pair under the same proper rigid transform');
    const experiment = await createProteinSuperpositionExperiment(input, job.comparisonOptions ?? {});
    return { content: serializeAnalysisRecord(experiment.record), residues: exportProteinSuperpositionTsv(experiment.record),
      contacts: null, identity: experiment.record.resultId, verified: false };
  }
  if ((value as {format?:unknown} | null)?.format === 'phage-explorer-protein-coordinates') {
    progress('Validating local mmCIF coordinates and explicit residue correspondence');
    const { input } = parseProteinCoordinates(value);
    if (job.operation === 'inspect') {
      if (job.options && Object.keys(job.options).length) throw new Error('inspect validates inputs without analysis settings.');
      return {content:JSON.stringify(input,null,2),residues:null,contacts:null,identity:null,verified:false};
    }
    progress(job.options?.surface ? 'Computing supplied heavy-atom solvent accessibility and C-alpha geometry'
      : 'Computing supplied query/partner C-alpha geometry');
    const experiment=await createProteinCoordinateExperiment(input,job.options ?? {});
    return {content:serializeAnalysisRecord(experiment.record),residues:exportProteinCoordinateTsv(experiment.record,'residues'),
      contacts:exportProteinCoordinateTsv(experiment.record,'contacts'),identity:experiment.record.resultId,verified:false,
      ...(experiment.result.surface ? {surface:exportProteinCoordinateTsv(experiment.record,'surface')} : {})};
  }
  progress('Validating versioned protein reference sources and mappings');
  const reference=await parseProteinReferenceBundle(value);
  if (job.operation === 'inspect') {
    if (job.options && Object.keys(job.options).length) throw new Error('inspect validates the reference without analysis settings.');
    return {content:JSON.stringify(reference,null,2),residues:null,contacts:null,identity:null,verified:false};
  }
  progress('Computing observed alignment diversity and C-alpha geometry');
  const experiment=await createProteinStructureExperiment(reference,job.options ?? {});
  return {content:serializeAnalysisRecord(experiment.record),residues:exportProteinStructureTsv(experiment.record,'residues'),
    contacts:exportProteinStructureTsv(experiment.record,'contacts'),identity:experiment.record.resultId,verified:false};
}

declare const PHAGE_PROTEIN_STRUCTURE_WORKER: string | undefined;
export function runProteinStructureJob(job: ProteinStructureJob, signal?: AbortSignal,
  progress: (message: string) => void = () => {}): Promise<ProteinStructureJobResult> {
  if (signal?.aborted) return Promise.reject(new DOMException('Protein structure operation cancelled.','AbortError'));
  return new Promise((resolveResult,reject) => {
    let settled=false;
    const url=typeof PHAGE_PROTEIN_STRUCTURE_WORKER === 'string'
      ? new URL(PHAGE_PROTEIN_STRUCTURE_WORKER,import.meta.url)
      : new URL('../workers/protein-structure-worker.ts',import.meta.url);
    const worker=new Worker(url);
    const finish=(error: Error|null,result?: ProteinStructureJobResult) => {
      if (settled) return; settled=true;
      signal?.removeEventListener('abort',abort); void worker.terminate().catch(()=>{});
      if (error) reject(error); else resolveResult(result!);
    };
    const abort=()=>finish(new DOMException('Protein structure operation cancelled.','AbortError'));
    worker.on('message',(message: ProteinStructureJobMessage)=>{
      if (settled) return;
      if (signal?.aborted) { abort(); return; }
      if (message.kind === 'progress') {
        try { progress(message.message); } catch (cause) { finish(cause instanceof Error ? cause : new Error(String(cause))); }
      } else if (message.kind === 'result') finish(null,message.result);
      else finish(new Error(message.kind === 'error' ? message.message : 'Invalid protein structure worker response.'));
    });
    worker.on('error',cause=>finish(cause instanceof Error ? cause : new Error(String(cause))));
    worker.on('exit',code=>finish(new Error('Protein structure worker exited before returning a result (code ' + code + ').')));
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) { abort(); return; }
    try { worker.postMessage(job); } catch (cause) { finish(cause instanceof Error ? cause : new Error(String(cause))); }
  });
}

export function parseProteinStructureCommand(args: string[]): ProteinStructureCommand|null {
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{
    protein:{type:'string'},chain:{type:'string'},scope:{type:'string'},cutoff:{type:'string'},separation:{type:'string'},
    surface:{type:'boolean'},'probe-radius':{type:'string'},'surface-points':{type:'string'},
    sequence:{type:'string'},'protein-start':{type:'string'},model:{type:'string'},'alt-location':{type:'string'},
    source:{type:'string'},citation:{type:'string'},demo:{type:'boolean'},partners:{type:'string'},
    alignment:{type:'string'},'alignment-target':{type:'string'},'alignment-source':{type:'string'},
    'alignment-citation':{type:'string'},'alignment-demo':{type:'boolean'},
    mobile:{type:'string'},'reference-row':{type:'string'},'mobile-row':{type:'string'},'fit-columns':{type:'string'},
    format:{type:'string'},output:{type:'string'},help:{type:'boolean',short:'h'},
  }});
  if (values.help || args.length===0) return null;
  const [operation,input]=positionals;
  if (positionals.length!==2 || !['prepare','prepare-comparison','inspect','analyze','compare','replay'].includes(operation)) {
    throw new Error('Expected protein-structure prepare|prepare-comparison|inspect|analyze|compare|replay INPUT. See protein-structure --help.');
  }
  if (!input.trim() || Object.values(values).some(value=>typeof value==='string' && !value.trim())) throw new Error('Paths and setting values must not be empty.');
  const format=values.format ?? 'json';
  if (!['json','residues','contacts','surface'].includes(format)) throw new Error('--format must be json, residues, contacts or surface.');
  if (operation === 'prepare-comparison') {
    if (!values.mobile || !values.alignment || !values['reference-row'] || !values['mobile-row']) throw new Error('prepare-comparison requires --mobile, --alignment, --reference-row and --mobile-row.');
    if (format !== 'json' || [values.protein, values.chain, values.scope, values.cutoff, values.separation, values.surface,
      values['probe-radius'], values['surface-points'], values.sequence, values['protein-start'], values.model, values['alt-location'],
      values.source, values.citation, values.demo, values.partners, values['alignment-target'], values['fit-columns']].some(value => value !== undefined)) {
      throw new Error('prepare-comparison emits input JSON and accepts only comparison sources and alignment attribution.');
    }
    if ([input, values.mobile, values.alignment].filter(value => value === '-').length > 1) throw new Error('Only one comparison source can use stdin.');
    return { operation, input, format: 'json', output: values.output === '-' ? undefined : values.output, options: {},
      comparisonPreparation: { mobile: values.mobile, alignment: values.alignment, referenceProteinId: values['reference-row'], mobileProteinId: values['mobile-row'],
        source: { kind: values['alignment-demo'] ? 'demo' : 'local', description: values['alignment-source'] ?? basename(values.alignment), reference: values['alignment-citation'] ?? null } } };
  }
  if ([values.mobile, values['reference-row'], values['mobile-row']].some(value => value !== undefined)) throw new Error('Comparison source paths and row IDs apply only to prepare-comparison.');
  if (values['fit-columns'] !== undefined && operation !== 'compare') throw new Error('--fit-columns applies only to compare; replay cannot override saved anchors.');
  if (operation === 'compare') {
    const prohibited = Object.entries(values).filter(([key]) => !['fit-columns','format','output','help'].includes(key));
    if (prohibited.length || !['json','residues'].includes(format)) throw new Error('compare accepts --fit-columns and json/residues output only; source selections are retained in its input.');
    let fitColumns: number[] | null = null;
    if (values['fit-columns'] !== undefined) {
      if (!/^[1-9]\d*(,[1-9]\d*)*$/.test(values['fit-columns'])) throw new Error('--fit-columns must be comma-separated positive one-based columns.');
      fitColumns = values['fit-columns'].split(',').map(Number);
      if (fitColumns.some(value => !Number.isSafeInteger(value)) || new Set(fitColumns).size !== fitColumns.length) throw new Error('--fit-columns must contain unique safe integer columns.');
    }
    return { operation, input, format: format as 'json' | 'residues', output: values.output === '-' ? undefined : values.output,
      options: {}, comparisonOptions: { fitColumns } };
  }
  if (operation==='prepare') {
    if (!values.sequence || !values.chain || values.chain==='none' || values['protein-start']===undefined) {
      throw new Error('prepare requires --sequence PROTEIN_FASTA, --chain LABEL and --protein-start N.');
    }
    if (format!=='json' || [values.protein,values.scope,values.cutoff,values.separation,values.surface,
      values['probe-radius'],values['surface-points']].some(value=>value!==undefined)) {
      throw new Error('prepare emits input JSON and accepts no analysis settings.');
    }
    if ([input,values.sequence,values.alignment,values.partners].filter(value=>value==='-').length>1) throw new Error('Only one preparation input can use stdin.');
    const hasAlignmentSettings=[values['alignment-target'],values['alignment-source'],values['alignment-citation'],values['alignment-demo']].some(value=>value!==undefined);
    if (values.alignment ? !values['alignment-target'] : hasAlignmentSettings) {
      throw new Error('An optional MSA requires both --alignment FILE and --alignment-target ID; its attribution applies only with that file.');
    }
    const proteinStart=Number(values['protein-start']),model=values.model===undefined?1:Number(values.model);
    if (!Number.isSafeInteger(proteinStart) || proteinStart<1 || !Number.isSafeInteger(model) || model<1 || model>9999) throw new Error('Protein start and model must be positive integers; model is at most 9999.');
    return {operation:'prepare',input,format:'json',output:values.output==='-'?undefined:values.output,options:{},
      preparation:{sequence:values.sequence,labelAsymId:values.chain,proteinStart,model,alternateLocation:values['alt-location']??null,
        source:{kind:values.demo?'demo':'local',description:values.source??basename(input),reference:values.citation??null},
        ...(values.partners ? { partners: values.partners } : {}),
        ...(values.alignment ? { alignment: { file:values.alignment,proteinId:values['alignment-target']!,
          source:{kind:values['alignment-demo']?'demo' as const:'local' as const,
            description:values['alignment-source']??basename(values.alignment),reference:values['alignment-citation']??null} } } : {})}};
  }
  if ([values.sequence,values['protein-start'],values.model,values['alt-location'],values.source,values.citation,values.demo,values.partners,
    values.alignment,values['alignment-target'],values['alignment-source'],values['alignment-citation'],values['alignment-demo']].some(value=>value!==undefined)) {
    throw new Error('Sequence, mapping and source options apply only to prepare; analysis and replay retain the embedded input.');
  }
  const hasSettings=[values.protein,values.chain,values.scope,values.cutoff,values.separation,values.surface,
    values['probe-radius'],values['surface-points']].some(value=>value!==undefined);
  if (operation==='inspect' && (hasSettings || format!=='json')) throw new Error('inspect accepts no analysis settings and emits reference JSON.');
  if (operation==='replay' && hasSettings) throw new Error('Replay cannot override saved protein structure settings.');
  if (operation==='analyze' && format==='surface' && !values.surface) throw new Error('Surface TSV analysis requires --surface.');
  const options: ProteinStructureOptions={};
  if (values.protein!==undefined) options.proteinId=values.protein;
  if (values.chain!==undefined) options.chainLabelAsymId=values.chain==='none' ? null : values.chain;
  if (values.scope!==undefined) {
    if (values.scope!=='chain' && values.scope!=='assembly') throw new Error('--scope must be chain or assembly.');
    options.contactScope=values.scope;
  }
  if (values.cutoff!==undefined) {
    const value=Number(values.cutoff); if (!Number.isFinite(value)) throw new Error('--cutoff must be numeric.');
    options.contactCutoffAngstrom=value;
  }
  if (values.separation!==undefined) {
    const value=Number(values.separation); if (!Number.isSafeInteger(value)) throw new Error('--separation must be an integer.');
    options.minSequenceSeparation=value;
  }
  if (!values.surface && (values['probe-radius']!==undefined || values['surface-points']!==undefined)) {
    throw new Error('--probe-radius and --surface-points require --surface.');
  }
  if (values.surface) {
    const probeRadiusAngstrom=values['probe-radius']===undefined?1.4:Number(values['probe-radius']);
    const pointsPerAtom=values['surface-points']===undefined?960:Number(values['surface-points']);
    if (!Number.isFinite(probeRadiusAngstrom) || probeRadiusAngstrom<0 || probeRadiusAngstrom>5) {
      throw new Error('--probe-radius must be a number from 0 to 5 Å.');
    }
    if (!Number.isSafeInteger(pointsPerAtom) || pointsPerAtom<60 || pointsPerAtom>9600) {
      throw new Error('--surface-points must be an integer from 60 to 9600.');
    }
    options.surface={probeRadiusAngstrom,pointsPerAtom};
  }
  return {operation:operation as ProteinStructureOperation,input,format:format as ProteinStructureCommand['format'],
    output:values.output==='-'?undefined:values.output,options};
}
function writeStream(stream: Writable,content: string): Promise<void> {
  return new Promise((resolveWrite,reject)=>{
    const fail=(error: Error)=>{stream.off('error',fail);reject(error);};
    stream.once('error',fail);
    stream.write(content,error=>{if(error){reject(error);return;}stream.off('error',fail);resolveWrite();});
  });
}
async function assertNewOutput(filename: string): Promise<void> {
  try { await lstat(filename); } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code==='ENOENT') return;
    throw cause;
  }
  throw new Error('Output already exists; choose a new file. Existing inputs and results are never overwritten.');
}
function clean(cause: unknown): string {
  return stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause))
    .replace(/[\u0000-\u001f\u007f-\u009f]/g,' ');
}
export async function runProteinStructureCommand(args: string[],io: ProteinStructureCommandIO): Promise<number> {
  let command: ProteinStructureCommand|null;
  try { command=parseProteinStructureCommand(args); }
  catch(cause){await writeStream(io.stderr,'Protein structure: '+clean(cause)+'\n');return 2;}
  if(!command){await writeStream(io.stdout,PROTEIN_STRUCTURE_HELP);return 0;}
  try {
    check(io.signal);
    const destination=command.output?resolve(command.output):undefined;
    if(destination) await assertNewOutput(destination);
    const limit=command.operation==='replay'?RECORD_LIMIT:['compare','inspect'].includes(command.operation)
      ?PROTEIN_SUPERPOSITION_LIMITS.inputBytes:PROTEIN_COORDINATE_LIMITS.bytes;
    const content=command.input==='-'?await readAbundanceStdin(io.stdin,limit,io.signal):await readAbundanceFile(command.input,limit,io.signal);
    check(io.signal);
    const progress=(message:string)=>{void writeStream(io.stderr,JSON.stringify({operation:command!.operation,phase:clean(message)})+'\n').catch(()=>{});};
    let preparation: ProteinStructureJob['preparation'];
    let comparisonPreparation: ProteinStructureJob['comparisonPreparation'];
    if (command.comparisonPreparation) {
      const { mobile, alignment, ...settings } = command.comparisonPreparation;
      const mobileText = mobile === '-' ? await readAbundanceStdin(io.stdin, PROTEIN_COORDINATE_LIMITS.bytes, io.signal)
        : await readAbundanceFile(mobile, PROTEIN_COORDINATE_LIMITS.bytes, io.signal);
      const alignmentText = alignment === '-' ? await readAbundanceStdin(io.stdin, PROTEIN_ALIGNMENT_LIMITS.bytes, io.signal)
        : await readAbundanceFile(alignment, PROTEIN_ALIGNMENT_LIMITS.bytes, io.signal);
      comparisonPreparation = { ...settings, mobileText, alignmentText, alignmentName: alignment === '-' ? 'stdin comparison alignment' : basename(alignment) };
    }
    if(command.preparation) {
      const {sequence,alignment,partners,...settings}=command.preparation;
      const proteinFasta=sequence==='-'?await readAbundanceStdin(io.stdin,PROTEIN_COORDINATE_LIMITS.proteinBytes,io.signal)
        :await readAbundanceFile(sequence,PROTEIN_COORDINATE_LIMITS.proteinBytes,io.signal);
      let attached: NonNullable<ProteinStructureJob['preparation']>['alignment'];
      if(alignment) {
        const fasta=alignment.file==='-'?await readAbundanceStdin(io.stdin,PROTEIN_ALIGNMENT_LIMITS.bytes,io.signal)
          :await readAbundanceFile(alignment.file,PROTEIN_ALIGNMENT_LIMITS.bytes,io.signal);
        attached={fasta,name:alignment.file==='-'?'stdin protein alignment':basename(alignment.file),
          proteinId:alignment.proteinId,source:alignment.source};
      }
      let partnerMappings: ProteinCoordinateInput['partners'];
      if(partners) {
        const text=partners==='-'?await readAbundanceStdin(io.stdin,PROTEIN_COORDINATE_LIMITS.bytes,io.signal)
          :await readAbundanceFile(partners,PROTEIN_COORDINATE_LIMITS.bytes,io.signal);
        partnerMappings=JSON.parse(text.replace(/^\uFEFF/, '')) as ProteinCoordinateInput['partners'];
        if(!Array.isArray(partnerMappings)) throw new Error('Partner mappings must be a JSON array.');
      }
      preparation={...settings,proteinFasta,...(attached?{alignment:attached}:{}),...(partnerMappings?{partners:partnerMappings}:{})};
    }
    check(io.signal);
    const result=await (io.execute??runProteinStructureJob)({operation:command.operation,
      input:{name:command.input==='-'?'stdin protein input':basename(command.input),text:content},
      options:command.options,...(preparation?{preparation}:{}), ...(comparisonPreparation ? { comparisonPreparation } : {}),
      ...(command.comparisonOptions ? { comparisonOptions: command.comparisonOptions } : {})},io.signal,progress);
    check(io.signal);
    const output=command.format==='json'?result.content+'\n':result[command.format];
    if(output===null || output===undefined) throw new Error(command.format==='surface'
      ? 'Surface TSV requires a coordinate experiment analyzed with --surface, or a saved surface experiment.'
      : 'The requested TSV section is unavailable. Structural comparisons provide residues TSV; input inspection does not produce analysis tables.');
    if(destination) await writeFile(destination,output,{encoding:'utf8',flag:'wx',mode:0o600});
    else await writeStream(io.stdout,output);
    return 0;
  } catch(cause) {
    await writeStream(io.stderr,'Protein structure: '+clean(cause)+'\n');
    return io.signal?.aborted || cause instanceof Error && cause.name==='AbortError'?130:1;
  }
}
export async function runProteinStructureProcess(args: string[]): Promise<void> {
  const controller=new AbortController(); let terminated=false;
  const interrupt=()=>controller.abort();
  const terminate=()=>{terminated=true;controller.abort();};
  process.on('SIGINT',interrupt);process.on('SIGTERM',terminate);
  try {
    const code=await runProteinStructureCommand(args,{stdin:process.stdin,stdout:process.stdout,stderr:process.stderr,signal:controller.signal});
    process.exitCode=code===130&&terminated?143:code;
  } finally {process.off('SIGINT',interrupt);process.off('SIGTERM',terminate);process.stdin.pause();}
}
