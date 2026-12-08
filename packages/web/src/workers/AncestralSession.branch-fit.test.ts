import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { createAlignedPhylogenyExperiment } from '../../../core/src/analysis/aligned-phylogeny';
import { rootAlignedPhylogenyExperiment } from '../../../core/src/analysis/phylogeny-rooting';
import type { AncestralDataset } from '../../../core/src/analysis/ancestral-reconstruction';
import { AncestralSession, ancestralAnalysisRequest, ancestralBranchFitRequest, executeAncestralRequest } from './AncestralSession';

const input=():AncestralDataset=>({format:'phage-explorer-ancestral',version:1,name:'Synthetic two-tip branch-fit oracle',
  source:{kind:'demo',description:'Six matches and two differences in eight synthetic homologous sites',reference:'Analytic JC69 pair distance with p=1/4',license:'CC0 synthetic fixture'},
  tree:{newick:'(a:0.1,b:0.3);',units:'substitutions/site',method:'Prespecified initial lengths',rooting:'Prespecified one-quarter root fraction'},
  alignment:{fasta:'\uFEFF>a\r\naaaaaaaa\r\n>b\r\naaaaaacc\r\n',homologous:true,method:'Explicit synthetic aligned sites',reference:'Synthetic test coordinates'}});
const realSession=()=>new AncestralSession(()=>new Worker(new URL('./ancestral.worker.ts',import.meta.url),{type:'module'}));
const distance=-.75*Math.log(2/3);

test('real browser worker fits an analytic JC69 pair, then explicitly reconstructs and replays its complete parent',async()=>{
  const session=realSession();session.activate();
  try{
    assert.equal(await session.run({kind:'load',input:input()}),true);
    assert.equal(session.getSnapshot().accepted!.record,null);
    const request=ancestralBranchFitRequest(session.getSnapshot().accepted!,{maxIterations:20});
    const work=session.run(request);
    // These edits happen before the worker is created, after the submission snapshot.
    request.options.maxIterations=1;
    assert.equal(await work,true,session.getSnapshot().error??'No branch fit');
    const fitted=session.getSnapshot().accepted!;assert.ok(fitted.branchFit&&fitted.record);
    assert.equal(fitted.result,null,'Fitting must not implicitly compute ancestors');
    assert.equal(fitted.record.method.id,'jc69-fixed-topology-branch-fit');
    assert.equal(fitted.branchFit.result.options.maxIterations,20);
    assert.deepEqual(fitted.branchFit.source,{kind:'ancestral',input:input()});
    assert.equal(fitted.branchFit.result.edges.length,1);
    assert.ok(Math.abs(fitted.branchFit.result.edges[0].fittedLength-distance)<2e-7);
    assert.ok(fitted.branchFit.result.fittedLogLikelihood>=fitted.branchFit.result.startingLogLikelihood);
    assert.equal(fitted.branchFit.result.rootConstraint.kind,'degree-two');
    if(fitted.branchFit.result.rootConstraint.kind==='degree-two')assert.equal(fitted.branchFit.result.rootConstraint.firstFraction,.25);
    assert.equal(fitted.input.alignment.fasta,input().alignment.fasta);
    assert.notEqual(fitted.input.tree.newick,input().tree.newick);
    const fitContent=serializeAnalysisRecord(fitted.branchFit.record);
    assert.equal(fitted.branchFitSource!.content,fitContent);
    const reconstruction=ancestralAnalysisRequest(fitted,{startColumn:2,endColumn:5,minPosterior:.7});
    assert.equal(reconstruction.kind,'analyze-fitted');
    assert.equal(await session.run(reconstruction),true,session.getSnapshot().error??'No conditional reconstruction');
    const computed=session.getSnapshot().accepted!;assert.ok(computed.record&&computed.result&&computed.branchFit);
    assert.equal(computed.record.method.id,'jc69-fitted-ancestral');
    assert.equal(computed.branchFitResultId,fitted.branchFitResultId);
    assert.equal(serializeAnalysisRecord(computed.branchFit.record),fitContent);
    assert.deepEqual(computed.result.sites.map(site=>site.column),[2,3,4,5]);
    assert.equal(computed.branchFit.result.options.endColumn,8,'Reconstruction settings cannot change fit settings');
    const content=serializeAnalysisRecord(computed.record);
    assert.equal(await session.run({kind:'import',content}),true,session.getSnapshot().error??'Replay failed');
    const replayed=session.getSnapshot().accepted!;
    assert.equal(replayed.verified,true);assert.equal(serializeAnalysisRecord(replayed.record!),content);
    assert.equal(replayed.branchFitSource!.content,fitContent);
    const refit=ancestralBranchFitRequest(replayed,{maxIterations:20});
    assert.deepEqual(refit.source,{kind:'ancestral',input:input()});
    assert.equal(await session.run(refit),true);
    assert.equal(session.getSnapshot().accepted!.record!.resultId,fitted.record.resultId);
    assert.equal(session.getSnapshot().accepted!.result,null);
  }finally{session.deactivate();}
},20000);

test('branch fitting and reconstructed restoration preserve a freshly replayed rooted phylogeny parent',async()=>{
  const fasta='\uFEFF>A original\r\nAAAAAAAAAAAAAAAAR-N?\r\n>B original\r\nAAAAAAAAAAAAAAAAAANN\r\n>C original\r\nCCCCAAAAAAAAAAAAY-??\r\n>D original\r\nCCCCAAAAAAAAAAAACANN\r\n';
  const original=await createAlignedPhylogenyExperiment({name:'Synthetic rooted fitting parent',kind:'demo',reference:'Synthetic quartet',fasta},{distance:'jc69',bootstrap:0});
  const rooted=await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(original.record),{
    outgroup:['A','B'],fractionFromOutgroup:.25,dateIndependent:true,evidence:'Prespecified synthetic outgroup and root fraction',
  });
  const canonical=serializeAnalysisRecord(rooted.record),content='\uFEFF'+canonical+'\n',license='Synthetic fixture; reuse permitted.';
  const prepared=await executeAncestralRequest({kind:'prepare-rooted',content,license});
  const request=ancestralBranchFitRequest(prepared,{endColumn:16,maxIterations:20});
  assert.deepEqual(request.source,{kind:'rooted-nj',content:canonical,license});
  const fitted=await executeAncestralRequest(request);assert.ok(fitted.branchFit);
  assert.equal(fitted.rootedResultId,rooted.record.resultId);assert.equal(fitted.unrootedResultId,original.record.resultId);
  assert.deepEqual(fitted.branchFit.source,{kind:'rooted-nj',content:canonical,license});
  assert.equal(fitted.columns,20,'Tree-distance exclusions must not discard original alignment columns');
  const reconstruction=await executeAncestralRequest(ancestralAnalysisRequest(fitted,{endColumn:4}));
  const replay=await executeAncestralRequest({kind:'import',content:serializeAnalysisRecord(reconstruction.record!)});
  assert.equal(replay.verified,true);assert.equal(replay.branchFitResultId,fitted.record!.resultId);
  assert.equal(replay.rootedResultId,rooted.record.resultId);assert.equal(replay.unrootedResultId,original.record.resultId);
  assert.deepEqual(replay.branchFit!.source,fitted.branchFit.source);
  assert.deepEqual(ancestralBranchFitRequest(replay,{}).source,{kind:'rooted-nj',content:canonical,license});
},20000);

test('rehashed branch-fit claims and incompatible reconstruction assumptions are rejected before replacing accepted evidence',async()=>{
  const fitted=await executeAncestralRequest({kind:'fit-branches',source:{kind:'ancestral',input:input()},options:{}});
  const record=structuredClone(fitted.record!);
  const field=Object.values(record.fields).find(field=>field.value&&typeof field.value==='object'&&!Array.isArray(field.value)&&'fittedLogLikelihood' in field.value);
  assert.ok(field&&field.value&&typeof field.value==='object');
  (field.value as {fittedLogLikelihood:number}).fittedLogLikelihood+=1;
  const forged=await createAnalysisRecord({...record,inputs:record.inputs.map(({sha256:_sha,...source})=>source)});
  const forgedContent=serializeAnalysisRecord(forged);
  await assert.rejects(executeAncestralRequest({kind:'analyze-fitted',content:forgedContent,options:{}}),/differ|recomput|match/i);
  const session=realSession();session.activate();
  try{
    assert.equal(await session.run({kind:'import',content:serializeAnalysisRecord(fitted.record!)}),true);
    const prior=session.getSnapshot().accepted;
    assert.equal(await session.run({kind:'import',content:forgedContent}),false);
    assert.strictEqual(session.getSnapshot().accepted,prior);assert.ok(session.getSnapshot().error);
    assert.equal(await session.run(ancestralAnalysisRequest(prior!,{substitution:{model:'HKY85',kappa:2,frequencies:[.25,.25,.25,.25],
      source:'Explicit unsupported fitted-parent substitution override',siteRates:[{rate:1,weight:1}]}})),false);
    assert.strictEqual(session.getSnapshot().accepted,prior);assert.match(session.getSnapshot().error!,/JC69|substitution/i);
  }finally{session.deactivate();}
},20000);
