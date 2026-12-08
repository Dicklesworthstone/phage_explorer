import React, { act, createContext } from 'react';
import { afterEach, beforeEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import createReconciler from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { exportJc69BranchFitTsv, replayJc69BranchFitExperiment, replayFittedAncestralExperiment } from '../../../../core/src/analysis/phylogeny-likelihood-fit';
import type { AncestralRequest } from '../../workers/AncestralSession';
import { AncestralReconstructionPanel } from './AncestralReconstructionPanel';

type Props=Record<string,unknown>;
const noop=()=>{};
/** Production React controls and actual Bun Worker calculation. This host
 * verifies event ownership and download content, not Chromium layout or focus. */
class Host {
  children:Host[]=[];parent:Host|null=null;
  constructor(public type:string,public props:Props={},public text=''){}
  append(child:Host){child.parent?.remove(child);child.parent=this;this.children.push(child);}
  remove(child:Host){this.children=this.children.filter(node=>node!==child);child.parent=null;}
  insert(child:Host,before:Host){this.append(child);this.children.pop();this.children.splice(this.children.indexOf(before),0,child);}
  get textContent():string{return this.text+this.children.map(child=>child.textContent).join('');}
  all():Host[]{return[this,...this.children.flatMap(child=>child.all())];}
}
type Config=createReconciler.HostConfig<string,Props,Host,Host,Host,
  never,never,never,never,Host,object,never,ReturnType<typeof setTimeout>,-1,null,null,null,never,never,never>;
let priority=NoEventPriority;
const context={};
const config:Config={
  supportsMutation:true,supportsPersistence:false,supportsHydration:false,
  isPrimaryRenderer:true,rendererVersion:'1',rendererPackageName:'phage-ancestral-controls',extraDevToolsConfig:null,
  bindToConsole:()=>noop,createInstance:(type,props)=>new Host(type,props),createTextInstance:text=>new Host('#text',{},text),
  appendInitialChild:(parent,child)=>parent.append(child),appendChild:(parent,child)=>parent.append(child),
  appendChildToContainer:(parent,child)=>parent.append(child),insertBefore:(parent,child,before)=>parent.insert(child,before),
  insertInContainerBefore:(parent,child,before)=>parent.insert(child,before),
  removeChild:(parent,child)=>parent.remove(child),removeChildFromContainer:(parent,child)=>parent.remove(child),
  clearContainer:parent=>{parent.children=[];},resetTextContent:node=>{node.text='';},
  commitTextUpdate:(node,_old,value)=>{node.text=value;},commitUpdate:(node,_type,_old,props)=>{node.props=props;},
  finalizeInitialChildren:()=>false,shouldSetTextContent:()=>false,
  getRootHostContext:()=>context,getChildHostContext:()=>context,getPublicInstance:node=>node,
  prepareForCommit:()=>null,resetAfterCommit:noop,preparePortalMount:noop,
  scheduleTimeout:setTimeout,cancelTimeout:clearTimeout,noTimeout:-1,supportsMicrotasks:true,scheduleMicrotask:queueMicrotask,
  getInstanceFromNode:()=>null,beforeActiveInstanceBlur:noop,afterActiveInstanceBlur:noop,
  prepareScopeUpdate:noop,getInstanceFromScope:()=>null,detachDeletedInstance:noop,
  NotPendingTransition:null,HostTransitionContext:createContext(null),resetFormInstance:noop,
  setCurrentUpdatePriority:value=>{priority=value;},getCurrentUpdatePriority:()=>priority,
  resolveUpdatePriority:()=>priority===NoEventPriority?DefaultEventPriority:priority,
  requestPostPaintCallback:noop,shouldAttemptEagerTransition:()=>false,trackSchedulerEvent:noop,
  resolveEventType:()=>null,resolveEventTimeStamp:()=>performance.now(),
  maySuspendCommit:()=>false,maySuspendCommitOnUpdate:()=>false,maySuspendCommitInSyncRender:()=>false,
  preloadInstance:()=>true,startSuspendingCommit:()=>null,suspendInstance:noop,
  suspendOnActiveViewTransition:noop,waitForCommitToBeReady:()=>null,getSuspendedCommitReason:()=>null,
};
const renderer=createReconciler(config),RealWorker=globalThis.Worker;
let container:Host,root:ReturnType<typeof renderer.createContainer>|undefined,errors:unknown[];
let downloads:Array<{name:string;blob:Blob}>,held:Array<()=>void>,hold:boolean;
let requests:AncestralRequest[],workers:OwnedWorker[];
const originals:Array<{owner:object;key:string;descriptor?:PropertyDescriptor}>=[];
function replace(owner:object,key:string,value:unknown){
  originals.push({owner,key,descriptor:Object.getOwnPropertyDescriptor(owner,key)});
  Object.defineProperty(owner,key,{configurable:true,writable:true,value});
}
class OwnedWorker {
  private worker:Worker;private kind='';terminated=false;
  onmessage:((event:MessageEvent)=>void)|null=null;onerror:((event:ErrorEvent)=>void)|null=null;onmessageerror:((event:MessageEvent)=>void)|null=null;
  constructor(url:string|URL,options?:WorkerOptions){
    this.worker=new RealWorker(url,options);workers.push(this);
    this.worker.onmessage=event=>{
      const deliver=this.onmessage;
      // Hold delivery of a genuine computed fit so cancellation races stay reproducible.
      if(hold&&this.kind==='fit-branches'&&event.data.kind==='result')held.push(()=>deliver?.(event));else deliver?.(event);
    };
    this.worker.onerror=event=>this.onerror?.(event);this.worker.onmessageerror=event=>this.onmessageerror?.(event);
  }
  postMessage(request:AncestralRequest){this.kind=request.kind;requests.push(structuredClone(request));this.worker.postMessage(request);}
  terminate(){this.terminated=true;this.worker.terminate();}
}
async function settle(action:()=>void=noop){
  await act(async()=>{renderer.flushSyncFromReconciler(action);await new Promise(resolve=>setTimeout(resolve,10));});
  if(errors.length)throw errors[0];
}
async function until(predicate:()=>boolean){
  const end=Date.now()+12000;
  while(!predicate()){if(Date.now()>end)throw new Error('Missing ancestral control state: '+container.textContent.slice(-2500));await settle();}
}
function find(predicate:(node:Host)=>boolean):Host{const node=container.all().find(predicate);assert.ok(node,'Missing mounted ancestral control');return node;}
function control(label:string,type:string):Host{
  const named=find(node=>node.type==='label'&&node.textContent.startsWith(label));
  const node=named.all().find(child=>child.type===type)??container.all().find(child=>child.type===type&&child.props.id===named.props.htmlFor);
  assert.ok(node,'Missing labelled '+type);return node;
}
function enabled(node:Host){for(let current:Host|null=node;current;current=current.parent)assert(!current.props.disabled,'Disabled control');}
function invoke(node:Host,event:string,value:unknown={}){enabled(node);const handler=node.props[event];assert.equal(typeof handler,'function');(handler as(value:unknown)=>void)(value);}
const change=(label:string,type:string,value:unknown)=>settle(()=>invoke(control(label,type),'onChange',{target:{value}}));
const click=(text:string)=>settle(()=>invoke(find(node=>node.type==='button'&&node.textContent===text),'onClick'));
const submit=(text:string)=>settle(()=>{
  let node:Host|null=find(item=>item.type==='button'&&item.textContent===text);enabled(node);
  while(node&&node.type!=='form')node=node.parent;assert.ok(node);invoke(node,'onSubmit',{preventDefault:noop});
});
const importFile=(content:string)=>settle(()=>invoke(control('Import ancestral dataset','input'),'onChange',{
  currentTarget:{files:[new File([content],'local-ancestral.json')],value:'local-ancestral.json'},
}));
const fitted=()=>container.all().find(node=>node.props['data-testid']==='jc69-branch-fit-result');
const reconstructed=()=>container.all().find(node=>node.props['data-testid']==='ancestral-result');
const dataset={format:'phage-explorer-ancestral',version:1,name:'Synthetic mounted branch-fit oracle',
  source:{kind:'demo',description:'Six matches and two differences in eight synthetic sites',reference:'Analytic JC69 pair distance p=1/4',license:'CC0 synthetic fixture'},
  tree:{newick:'(a:0.1,b:0.3);',units:'substitutions/site',method:'Prespecified lengths',rooting:'Prespecified one-quarter root'},
  alignment:{fasta:'\uFEFF>a\r\naaaaaaaa\r\n>b\r\naaaaaacc\r\n',homologous:true,method:'Explicit synthetic alignment',reference:'Synthetic homologous columns'}};
async function mount(){
  const fail=(cause:unknown)=>errors.push(cause);
  root=renderer.createContainer(container,ConcurrentRoot,null,false,null,'',fail,fail,fail,noop,null);
  await settle(()=>{renderer.updateContainerSync(<AncestralReconstructionPanel/>,root!,null);renderer.flushSyncWork();});
  await importFile(JSON.stringify(dataset));await until(()=>container.textContent.includes('2 matched tips; 8 alignment columns'));
}
beforeEach(()=>{
  errors=[];downloads=[];held=[];hold=false;requests=[];workers=[];container=new Host('root');
  replace(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);
  replace(globalThis,'window',{addEventListener:noop,removeEventListener:noop});
  replace(globalThis,'BroadcastChannel',undefined);replace(globalThis,'Worker',OwnedWorker);
  const blobs=new Map<string,Blob>();let id=0;
  replace(URL,'createObjectURL',(blob:Blob)=>{const url='blob:ancestral-controls-'+ ++id;blobs.set(url,blob);return url;});
  replace(URL,'revokeObjectURL',noop);
  replace(globalThis,'document',{body:{appendChild:noop},createElement:()=>({href:'',download:'',remove:noop,
    click(this:{href:string;download:string}){downloads.push({name:this.download,blob:blobs.get(this.href)!});}})});
});
afterEach(async()=>{
  if(root)await act(()=>{renderer.updateContainerSync(null,root!,null);renderer.flushSyncWork();});
  root=undefined;for(const worker of workers)if(!worker.terminated)worker.terminate();
  for(const entry of originals.reverse()){
    if(entry.descriptor)Object.defineProperty(entry.owner,entry.key,entry.descriptor);else Reflect.deleteProperty(entry.owner,entry.key);
  }
  originals.length=0;
});

test('mounted controls fit, inspect and export a JC69 oracle without implicitly reconstructing ancestors',async()=>{
  await mount();assert.equal(fitted(),undefined);assert.equal(reconstructed(),undefined);
  await change('Maximum fitting iterations','input','20');await submit('Fit JC69 branch lengths');await until(()=>!!fitted());
  assert.equal(reconstructed(),undefined,'Fit acceptance must require a separate reconstruction action');
  assert.ok(container.textContent.includes('SYNTHETIC INPUT — NOT EMPIRICAL PHYLOGENETIC EVIDENCE'));
  assert.ok(container.textContent.includes('one fitted unrooted edge'));
  assert.equal(find(node=>node.type==='button'&&node.textContent==='Export ancestral evidence').props.disabled,true);
  for(const label of ['Export branch-fit evidence JSON','Export branch-fit evidence TSV','Export fitted Newick only (no parent lineage)'])await click(label);
  const fitContent=await downloads[0].blob.text(),fit=await replayJc69BranchFitExperiment(fitContent);
  assert.equal(fitted()!.props['data-result-id'],fit.record.resultId);
  assert.ok(Math.abs(fit.result.edges[0].fittedLength+.75*Math.log(2/3))<2e-7);
  assert.equal(await downloads[1].blob.text(),exportJc69BranchFitTsv(fit));assert.equal(await downloads[2].blob.text(),fit.result.fittedNewick+'\n');
  const table=find(node=>node.type==='table'&&node.props['aria-label']==='Every original and fitted branch');
  assert.equal(table.all().find(node=>node.type==='tbody')!.children.length,fit.result.edges.length);
  assert.ok(container.textContent.includes('First-child fraction 0.25'));
},25000);

test('mounted fitted reconstruction preserves its parent through draft edits, fresh replay and rejected false claims',async()=>{
  await mount();await submit('Fit JC69 branch lengths');await until(()=>!!fitted());
  await click('Export branch-fit evidence JSON');const fitContent=await downloads[0].blob.text(),fit=await replayJc69BranchFitExperiment(fitContent);
  assert.equal(container.all().some(node=>node.type==='label'&&node.textContent.startsWith('Substitution model settings')),false);
  await change('Last branch-fit alignment column','input','4');assert.ok(container.textContent.includes('Draft branch-fit settings are not applied'));
  await click('Export branch-fit evidence JSON');assert.equal(await downloads[1].blob.text(),fitContent);
  await change('First alignment column','input','2');await change('Last alignment column','input','5');
  await submit('Reconstruct ancestors from accepted branch fit');await until(()=>!!reconstructed());
  assert.equal(fitted()!.props['data-result-id'],fit.record.resultId);
  assert.ok(container.all().some(node=>node.type==='svg'&&node.props['aria-label']==='Fitted tree and selectable ancestral nodes'));
  await click('Export ancestral evidence');const evidence=await downloads[2].blob.text(),computed=await replayFittedAncestralExperiment(evidence);
  assert.equal(computed.branchFitResultId,fit.record.resultId);assert.equal(computed.branchFit.result.options.endColumn,8);
  assert.deepEqual(computed.result.sites.map(site=>site.column),[2,3,4,5]);assert.equal(serializeAnalysisRecord(computed.branchFit.record),fitContent);
  await click('Export conditional ancestral FASTA');assert.match(await downloads[3].blob.text(),/>n0 conditional-JC69/);
  await change('Consensus posterior threshold','input','0.7');await click('Export ancestral evidence');assert.equal(await downloads[4].blob.text(),evidence);
  await importFile(evidence);await until(()=>container.textContent.includes('Verified fresh replay'));
  assert.equal(reconstructed()!.props['data-result-id'],computed.record.resultId);assert.equal(control('Consensus posterior threshold','input').props.value,'0.9');
  const changed=await parseAnalysisRecord(fitContent);
  const claim=Object.values(changed.fields).find(field=>field.value&&typeof field.value==='object'&&!Array.isArray(field.value)&&'fittedLogLikelihood' in field.value);
  assert.ok(claim&&claim.value&&typeof claim.value==='object');(claim.value as{fittedLogLikelihood:number}).fittedLogLikelihood+=1;
  const falseRecord=await createAnalysisRecord({...changed,inputs:changed.inputs.map(({sha256:_sha,...source})=>source)});
  await importFile(serializeAnalysisRecord(falseRecord));await until(()=>container.all().some(node=>node.props['data-testid']==='ancestral-error'));
  assert.equal(reconstructed()!.props['data-result-id'],computed.record.resultId);assert.equal(fitted()!.props['data-result-id'],fit.record.resultId);
  await click('Export ancestral evidence');assert.equal(await downloads[5].blob.text(),evidence);
  assert.deepEqual(requests.map(request=>request.kind),['import','fit-branches','analyze-fitted','import','import']);
},30000);

test('mounted cancellation discards a genuine completed branch-fit reply and keeps accepted exports immutable',async()=>{
  await mount();await submit('Fit JC69 branch lengths');await until(()=>!!fitted());
  const id=fitted()!.props['data-result-id'];await click('Export branch-fit evidence JSON');const evidence=await downloads[0].blob.text();
  await change('Maximum fitting iterations','input','1');hold=true;await submit('Refit from original tree and alignment');await until(()=>held.length===1);
  assert.throws(()=>enabled(control('Maximum fitting iterations','input')),/Disabled control/);
  await click('Cancel ancestral work');assert.equal(workers.at(-1)!.terminated,true);
  await settle(()=>held[0]());assert.equal(fitted()!.props['data-result-id'],id);assert.equal(reconstructed(),undefined);
  await click('Export branch-fit evidence JSON');assert.equal(await downloads[1].blob.text(),evidence);
  hold=false;await submit('Refit from original tree and alignment');await until(()=>fitted()!.props['data-result-id']!==id);
  assert.equal(requests.at(-1)!.kind,'fit-branches');
  const request=requests.at(-1)!;if(request.kind==='fit-branches')assert.deepEqual(request.source,{kind:'ancestral',input:dataset});
},25000);
