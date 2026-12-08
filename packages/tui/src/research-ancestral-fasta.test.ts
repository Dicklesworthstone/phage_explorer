import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createJc69BranchFitExperiment, createFittedAncestralExperiment } from '../../core/src/analysis/phylogeny-likelihood-fit';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import { runTerminalResearchWorker, type TerminalWorker } from '../../../scripts/research-workflow';
import { executeTerminalResearchRequest, type TerminalResearchResult } from './research-replay.worker';

const signal=()=>new AbortController().signal;
async function fixture(){
  const fit=await createJc69BranchFitExperiment({kind:'ancestral',input:{format:'phage-explorer-ancestral',version:1,
    name:'Synthetic native FASTA projection oracle',source:{kind:'demo',description:'Six identical and two different observed tip pairs',
      reference:'Synthetic p=1/4 JC69 distance and one-quarter root',license:'CC0 synthetic fixture'},
    tree:{newick:'(a:0.1,b:0.3);',units:'substitutions/site',method:'Prespecified starting lengths',rooting:'Prespecified one-quarter fraction'},
    alignment:{fasta:'>a\nAAAAAAAA\n>b\nAAAAAACC\n',homologous:true,method:'Synthetic homologous coordinates',reference:'Synthetic fixture'},
  }});
  const reconstruction=await createFittedAncestralExperiment(serializeAnalysisRecord(fit.record));
  return{fit,reconstruction,content:serializeAnalysisRecord(reconstruction.record)};
}
/** Hostile transport fixture only. Every seed report comes from the real
 * numerical replay; mutations below test the native acceptance boundary. */
class ReplyWorker extends EventEmitter {
  terminations=0;
  constructor(private readonly reply:TerminalResearchResult){super();}
  postMessage(){queueMicrotask(()=>this.emit('message',this.reply));}
  terminate(){this.terminations++;return Promise.resolve(0);}
}

test('native shared replay accepts fitted ancestral FASTA from its actual worker with the complete fit parent intact',async()=>{
  const {fit,reconstruction,content}=await fixture();
  const result=await runTerminalResearchWorker({type:'replay-experiment',content,outputFormat:'fasta'},signal());
  assert.ok(result.type==='experiment-replayed');assert.equal(result.report.verified,true);
  assert.equal(result.report.resultId,reconstruction.record.resultId);
  assert.equal(result.report.method.id,'jc69-fitted-ancestral');
  assert.equal(result.report.inputs[0].id,'branchFit');
  assert.equal(result.report.inputs[0].sha256,reconstruction.record.inputs[0].sha256);
  assert.equal((reconstruction.record.inputs[0].data as {resultId:string}).resultId,fit.record.resultId);
  // The accepted .9 threshold resolves the six matching sites and withholds
  // the two different-tip states under the explicitly supplied root split.
  assert.equal(result.exportText,'>n0 conditional-JC69 columns=1-8 threshold=0.9\nAAAAAANN\n');
},10000);

test('native shared replay rejects substituted ancestral bases or threshold headers beside an otherwise genuine verified report',async()=>{
  const {content}=await fixture(),request={type:'replay-experiment' as const,content,outputFormat:'fasta' as const};
  const actual=await executeTerminalResearchRequest(request);assert.ok(actual.type==='experiment-replayed');
  for(const output of [actual.exportText!.replace('AAAAAANN','AAAAAAAA'),actual.exportText!.replace('threshold=0.9','threshold=0.7')]){
    const worker=new ReplyWorker({...actual,exportText:output});
    await assert.rejects(runTerminalResearchWorker(request,signal(),undefined,()=>worker as unknown as TerminalWorker),/FASTA output differs from the verified experiment projection/);
    assert.equal(worker.terminations,1);
  }
},10000);

test('native FASTA projection dispatch rejects an un-reconstructed branch fit, unsupported versions and nonaccepted reconstruction fields',async()=>{
  const {fit,reconstruction,content}=await fixture();
  const branchContent=serializeAnalysisRecord(fit.record);
  const fitReply=await executeTerminalResearchRequest({type:'replay-experiment',content:branchContent,outputFormat:'none'});
  assert.ok(fitReply.type==='experiment-replayed');
  const premature=new ReplyWorker({...fitReply,exportText:'>n0 invented\nAAAAAAAA\n'});
  await assert.rejects(runTerminalResearchWorker({type:'replay-experiment',content:branchContent,outputFormat:'fasta'},signal(),undefined,
    ()=>premature as unknown as TerminalWorker),/requires a supported attachment, excision or fitted ancestral experiment/);
  const actual=await executeTerminalResearchRequest({type:'replay-experiment',content,outputFormat:'fasta'});
  assert.ok(actual.type==='experiment-replayed');
  for(const mutate of [
    (record:AnalysisRecord)=>{record.method.version='unsupported';},
    (record:AnalysisRecord)=>{record.fields.reconstruction.value={unaccepted:'no numerical states'};},
    (record:AnalysisRecord)=>{(record.fields.reconstruction.value as {options:{minPosterior:number}}).options.minPosterior=.7;},
  ]){
    const changed=structuredClone(reconstruction.record);mutate(changed);
    const record=await createAnalysisRecord({...changed,inputs:changed.inputs.map(({sha256:_sha,...input})=>input)});
    const altered=serializeAnalysisRecord(record);
    const worker=new ReplyWorker({...actual,report:{...actual.report,inputRecordSha256:createHash('sha256').update(altered).digest('hex'),
      method:record.method,cacheKey:record.cacheKey,resultId:record.resultId}});
    await assert.rejects(runTerminalResearchWorker({type:'replay-experiment',content:altered,outputFormat:'fasta'},signal(),undefined,
      ()=>worker as unknown as TerminalWorker),/FASTA output requires/);
    assert.equal(worker.terminations,1);
  }
},10000);
