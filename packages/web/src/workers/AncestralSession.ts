/** Private alignment/tree input and fresh reconstruction share one cancellable owner. */
import { createAncestralRecord, parseAncestralFasta, reconstructAncestors, replayAncestralRecord,
  resolveAncestralOptions, validateAncestralDataset, type AncestralDataset, type AncestralOptions,
  type AncestralResult } from '../../../core/src/analysis/ancestral-reconstruction';
import type { AnalysisRecord } from '../../../core/src/analysis-result';
import type { RootedAncestralSource } from '../../../core/src/analysis/phylogeny-rooting';
import { createJc69BranchFitExperiment, replayJc69BranchFitExperiment, createFittedAncestralExperiment,
  replayFittedAncestralExperiment, type Jc69BranchFitOptions, type Jc69BranchFitSource,
} from '../../../core/src/analysis/phylogeny-likelihood-fit';

export type AcceptedAncestralBranchFit = Awaited<ReturnType<typeof createJc69BranchFitExperiment>>;

export type AncestralRequest = { kind:'load'; input:AncestralDataset }
  | { kind:'import'; content:string }
  | { kind:'prepare-rooted'; content:string; license:string }
  | { kind:'fit-branches'; source:Jc69BranchFitSource; options:Partial<Jc69BranchFitOptions> }
  | { kind:'analyze-fitted'; content:string; options:Partial<AncestralOptions> }
  | { kind:'analyze-rooted'; rootedSource:RootedAncestralSource; options:Partial<AncestralOptions> }
  | { kind:'analyze'; input:AncestralDataset; options:Partial<AncestralOptions> };
export interface AncestralWork {
  input:AncestralDataset; columns:number; tips:number; options:AncestralOptions;
  result:AncestralResult|null; record:AnalysisRecord|null; verified:boolean;
  rootedSource?:RootedAncestralSource; rootedResultId?:string; unrootedResultId?:string;
  branchFit?:AcceptedAncestralBranchFit; branchFitSource?:{content:string}; branchFitResultId?:string;
}
export type AncestralMessage = {kind:'progress';phase:string}|{kind:'result';value:AncestralWork}|{kind:'error';message:string};

/** Re-analysis keeps the accepted alignment and explicit root as its source. */
export function ancestralAnalysisRequest(accepted:AncestralWork, options:Partial<AncestralOptions>):AncestralRequest {
  return accepted.branchFitSource ? {kind:'analyze-fitted',content:accepted.branchFitSource.content,options}
    : accepted.rootedSource ? {kind:'analyze-rooted',rootedSource:accepted.rootedSource,options}
    : {kind:'analyze',input:accepted.input,options};
}

/** Refitting starts from the original evidence, never relabels the fitted tree
 * as a newly supplied phylogram or discards a verified rooted parent. */
export function ancestralBranchFitRequest(accepted:AncestralWork, options:Partial<Jc69BranchFitOptions>):Extract<AncestralRequest,{kind:'fit-branches'}> {
  const source:Jc69BranchFitSource=accepted.branchFit?.source??(accepted.rootedSource
    ?{kind:'rooted-nj',...accepted.rootedSource}:{kind:'ancestral',input:accepted.input});
  return {kind:'fit-branches',source,options};
}

async function branchWork(branchFit:AcceptedAncestralBranchFit, verified:boolean):Promise<AncestralWork>{
  const {serializeAnalysisRecord}=await import('../../../core/src/analysis-result');
  const input=branchFit.fittedInput,rows=parseAncestralFasta(input.alignment.fasta);
  const options=resolveAncestralOptions(rows[0].sequence.length,{
    startColumn:branchFit.result.options.startColumn,endColumn:branchFit.result.options.endColumn,
    gapPolicy:branchFit.result.options.gapPolicy,
  });
  return {input,columns:rows[0].sequence.length,tips:rows.length,options,result:null,record:branchFit.record,verified,
    branchFit,branchFitSource:{content:serializeAnalysisRecord(branchFit.record)},branchFitResultId:branchFit.record.resultId,
    rootedResultId:branchFit.rootedResultId,unrootedResultId:branchFit.unrootedResultId};
}

export async function executeAncestralRequest(request:AncestralRequest, progress:(phase:string)=>void=()=>{}):Promise<AncestralWork>{
  if(!request||typeof request!=='object')throw new Error('Unsupported ancestral request.');
  progress('Validating homologous alignment, tree and provenance');
  let input:AncestralDataset;
  if(request.kind==='import'){
    if(typeof request.content!=='string'||new TextEncoder().encode(request.content).length>10*1024*1024)throw new Error('Ancestral file exceeds the 10 MiB limit.');
    const content=request.content.replace(/^\uFEFF/,''), decoded:unknown=JSON.parse(content);
    if(decoded&&typeof decoded==='object'&&'format' in decoded&&decoded.format==='phage-explorer-analysis'){
      progress('Verifying saved inputs and recomputing ancestral evidence');
      const method='method' in decoded?decoded.method:null;
      if(method&&typeof method==='object'&&'id' in method&&method.id==='jc69-fixed-topology-branch-fit'){
        progress('Recomputing fixed-topology branch fitting and its complete source chain');
        return branchWork(await replayJc69BranchFitExperiment(content,progress),true);
      }
      if(method&&typeof method==='object'&&'id' in method&&method.id==='jc69-fitted-ancestral'){
        progress('Recomputing branch fit and conditional reconstruction from original evidence');
        const replay=await replayFittedAncestralExperiment(content,progress);
        const rows=parseAncestralFasta(replay.input.alignment.fasta);
        return {...replay,columns:rows[0].sequence.length,tips:rows.length,options:replay.result.options,verified:true};
      }
      const replay=method&&typeof method==='object'&&'id' in method&&method.id==='rooted-nj-ancestral'
        ?await (await import('../../../core/src/analysis/phylogeny-rooting')).replayRootedAncestralExperiment(content,undefined,progress)
        :await replayAncestralRecord(content,progress);
      const rows=parseAncestralFasta(replay.input.alignment.fasta);
      return {...replay,columns:rows[0].sequence.length,tips:rows.length,options:replay.result.options,verified:true};
    }
    input=validateAncestralDataset(decoded);
  }else if(request.kind==='fit-branches'){
    progress('Fitting JC69 branch lengths on the fixed supplied topology');
    return branchWork(await createJc69BranchFitExperiment(request.source,request.options,progress),false);
  }else if(request.kind==='analyze-fitted'){
    if(typeof request.content!=='string'||new TextEncoder().encode(request.content).length>10*1024*1024)throw new Error('Branch-fit evidence exceeds the 10 MiB limit.');
    progress('Replaying the accepted branch fit before conditional ancestral reconstruction');
    const experiment=await createFittedAncestralExperiment(request.content,request.options,progress);
    const rows=parseAncestralFasta(experiment.input.alignment.fasta);
    return {...experiment,columns:rows[0].sequence.length,tips:rows.length,options:experiment.result.options,verified:false};
  }else if(request.kind==='prepare-rooted'){
    const {content,license}=request;
    progress('Recomputing the original alignment and explicit root before preparing ancestral input');
    const {prepareRootedAncestralDataset}=await import('../../../core/src/analysis/phylogeny-rooting');
    const prepared=await prepareRootedAncestralDataset(content,license);
    const rows=parseAncestralFasta(prepared.input.alignment.fasta);
    return {...prepared,columns:rows[0].sequence.length,tips:rows.length,
      options:resolveAncestralOptions(rows[0].sequence.length),result:null,record:null,verified:false};
  }else if(request.kind==='analyze-rooted'){
    if(!request.rootedSource||typeof request.rootedSource!=='object'||Array.isArray(request.rootedSource)
      ||Object.keys(request.rootedSource).sort().join('|')!=='content|license')throw new Error('A rooted source requires its exact content and alignment license.');
    // Capture the parent and nested model assumptions before loading the producer.
    const {content,license}=request.rootedSource, options=structuredClone(request.options);
    const {createRootedAncestralExperiment}=await import('../../../core/src/analysis/phylogeny-rooting');
    const experiment=await createRootedAncestralExperiment(content,license,options,undefined,progress);
    const rows=parseAncestralFasta(experiment.input.alignment.fasta);
    return {...experiment,columns:rows[0].sequence.length,tips:rows.length,options:experiment.result.options,verified:false};
  }else if(request.kind==='load'||request.kind==='analyze')input=validateAncestralDataset(request.input);
  else throw new Error('Unsupported ancestral operation.');
  const rows=parseAncestralFasta(input.alignment.fasta);
  if(request.kind==='analyze'){
    const result=reconstructAncestors(input,request.options,progress);
    progress('Binding exact inputs, model and posterior evidence');
    return {input,columns:rows[0].sequence.length,tips:rows.length,options:result.options,result,
      record:await createAncestralRecord(input,result),verified:false};
  }
  return {input,columns:rows[0].sequence.length,tips:rows.length,options:resolveAncestralOptions(rows[0].sequence.length),result:null,record:null,verified:false};
}
export interface AncestralWorker {
  postMessage:(request:AncestralRequest)=>void; terminate:()=>void;
  onmessage:((event:MessageEvent<AncestralMessage>)=>void)|null;
  onerror:((event:ErrorEvent)=>void)|null; onmessageerror:((event:MessageEvent)=>void)|null;
}
interface Snapshot { accepted:AncestralWork|null; busy:boolean; phase:string; error:string|null; notice:string|null }
const aborted=()=>new DOMException('Ancestral work cancelled','AbortError');
function awaitRead<T>(read:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(aborted());
    if(signal.aborted){void read.catch(()=>{});cancel();return;}
    signal.addEventListener('abort',cancel,{once:true});
    void read.then(value=>{signal.removeEventListener('abort',cancel);resolve(value);},error=>{signal.removeEventListener('abort',cancel);reject(error);});
  });
}
export class AncestralSession {
  private active=false; private owner:AbortController|null=null;
  private readonly listeners=new Set<()=>void>();
  private snapshot:Snapshot={accepted:null,busy:false,phase:'',error:null,notice:null};
  constructor(private readonly factory:()=>AncestralWorker){}
  getSnapshot=():Snapshot=>this.snapshot;
  subscribe=(listener:()=>void):(()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  private publish(update:Partial<Snapshot>):void{this.snapshot={...this.snapshot,...update};for(const listener of this.listeners)listener();}
  activate=():void=>{this.active=true;};
  deactivate=():void=>{this.active=false;this.cancel();};
  cancel=():void=>{
    const old=this.owner;this.owner=null;old?.abort();
    this.publish({busy:false,phase:'',...(old?{notice:'Ancestral work cancelled; accepted evidence was preserved.'}:{})});
  };
  run=async(input:AncestralRequest|Promise<AncestralRequest>):Promise<boolean>=>{
    if(!this.active){if(input instanceof Promise)void input.catch(()=>{});return false;}
    this.cancel();const owner=new AbortController();this.owner=owner;
    const current=()=>this.active&&this.owner===owner&&!owner.signal.aborted;
    this.publish({busy:true,error:null,notice:null,phase:'Reading local ancestral input'});
    try{
      const request=await awaitRead(input instanceof Promise?input.then(value=>structuredClone(value)):Promise.resolve(structuredClone(input)),owner.signal);
      if(!current())return false;
      const value=await new Promise<AncestralWork>((resolve,reject)=>{
        const worker=this.factory();let done=false;
        const finish=(value?:AncestralWork,error?:Error)=>{
          if(done)return;done=true;owner.signal.removeEventListener('abort',cancel);
          worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;
          try{worker.terminate();}catch{/* A completed or cancelled operation must still settle. */}
          if(error)reject(error);else resolve(value!);
        };
        const cancel=()=>finish(undefined,aborted());owner.signal.addEventListener('abort',cancel,{once:true});
        worker.onmessage=event=>{
          if(done||!current())return;const message=event.data;
          if(message?.kind==='progress'&&typeof message.phase==='string')this.publish({phase:message.phase});
          else if(message?.kind==='result'&&message.value?.input&&message.value.options&&Number.isSafeInteger(message.value.columns))finish(message.value);
          else finish(undefined,new Error(message?.kind==='error'?message.message:'Unexpected ancestral worker response.'));
        };
        worker.onerror=()=>finish(undefined,new Error('Ancestral worker failed. Retry the local operation.'));
        worker.onmessageerror=()=>finish(undefined,new Error('Ancestral worker response could not be read.'));
        try{if(owner.signal.aborted)cancel();else worker.postMessage(request);}
        catch(cause){finish(undefined,cause instanceof Error?cause:new Error(String(cause)));}
      });
      if(!current())return false;
      this.publish({accepted:value,notice:value.verified?'Verified fresh replay: complete numerical evidence and parent identities match.'
        :value.result?'Ancestral reconstruction computed. Inspect excluded sites and conditional model assumptions.'
        :value.branchFit?'Branch fit accepted. Inspect likelihood, boundaries and convergence, then explicitly reconstruct ancestors from this fit.'
        :'Alignment and tree loaded. Review inputs, then run reconstruction.'});
      return true;
    }catch(cause){if(current())this.publish({error:cause instanceof Error?cause.message:String(cause)});return false;}
    finally{if(current()){this.owner=null;this.publish({busy:false,phase:''});}}
  };
}
