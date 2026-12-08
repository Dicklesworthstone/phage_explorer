import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseAnalysisRecord, serializeAnalysisRecord, createAnalysisRecord } from '../../../core/src/analysis-result';
import { createAlignedPhylogenyExperiment } from '../../../core/src/analysis/aligned-phylogeny';
import { rootAlignedPhylogenyExperiment } from '../../../core/src/analysis/phylogeny-rooting';
import { exportJc69BranchFitTsv, replayJc69BranchFitExperiment, replayFittedAncestralExperiment } from '../../../core/src/analysis/phylogeny-likelihood-fit';
import { parseAncestralCommand, runAncestralCommand, runAncestralJob } from './ancestral';

const dataset=JSON.stringify({format:'phage-explorer-ancestral',version:1,name:'Synthetic native pair fit',
  source:{kind:'demo',description:'Six matches and two differences in eight synthetic homologous sites',reference:'Analytic JC69 distance for p=1/4',license:'CC0 fixture'},
  tree:{newick:'(a:0.1,b:0.3);',units:'substitutions/site',method:'Prespecified initial lengths',rooting:'Prespecified one-quarter root'},
  alignment:{fasta:'\uFEFF>a\r\naaaaaaaa\r\n>b\r\naaaaaacc\r\n',homologous:true,method:'Synthetic aligned sites',reference:'Explicit synthetic coordinates'}});
function capture(){let text='';return{stream:new Writable({write(chunk,_encoding,done){text+=String(chunk);done();}}),text:()=>text};}
function io(input:string){const out=capture(),err=capture();return{stdin:Readable.from([Buffer.from(input)]),stdout:out.stream,stderr:err.stream,output:out.text,errors:err.text};}

test('branch-fit commands enforce distinct fit, reconstruction and provenance contracts',()=>{
  assert.equal(parseAncestralCommand(['fit-branches','alignment-tree.json','--format','newick'])!.operation,'fit-branches');
  assert.equal(parseAncestralCommand(['fit-rooted','parent.json','--license','CC0 fixture','--format','tsv'])!.license,'CC0 fixture');
  assert.equal(parseAncestralCommand(['reconstruct-fitted','fit.json','--format','fasta'])!.operation,'reconstruct-fitted');
  assert.throws(()=>parseAncestralCommand(['fit-rooted','parent.json']),/requires --license/);
  assert.throws(()=>parseAncestralCommand(['fit-branches','d.json','--source','Relabelled']),/cannot override/);
  assert.throws(()=>parseAncestralCommand(['reconstruct-fitted','d.json','--license','Relabelled']),/cannot override/);
  assert.throws(()=>parseAncestralCommand(['fit-branches','d.json','--format','fasta']),/does not produce ancestral/);
  assert.throws(()=>parseAncestralCommand(['reconstruct-fitted','d.json','--format','newick']),/supports JSON or FASTA/);
  assert.throws(()=>parseAncestralCommand(['replay','r.json','--params','override.json']),/cannot override/);
});

test('actual native worker fits the independent pair oracle, exports every fitted edge and reconstructs only on request',async()=>{
  const initial=io('\uFEFF'+dataset+'\n');
  assert.equal(await runAncestralCommand(['fit-branches','-'],initial),0,initial.errors());
  const content=initial.output(),fit=await replayJc69BranchFitExperiment(content);
  assert.equal(fit.record.method.id,'jc69-fixed-topology-branch-fit');
  assert.equal(fit.input.alignment.fasta,JSON.parse(dataset).alignment.fasta);
  assert.equal(fit.result.edges.length,1);
  assert.ok(Math.abs(fit.result.edges[0].fittedLength+.75*Math.log(2/3))<2e-7);
  assert.ok(!initial.errors().includes('aaaaaacc'),'Progress must not emit private aligned sequence');
  const tsv=io(content);assert.equal(await runAncestralCommand(['replay','-','--format','tsv'],tsv),0,tsv.errors());
  assert.equal(tsv.output(),exportJc69BranchFitTsv(fit));
  const tree=io(content);assert.equal(await runAncestralCommand(['replay','-','--format','newick'],tree),0,tree.errors());
  assert.equal(tree.output(),fit.result.fittedNewick+'\n');
  const premature=io(content);assert.equal(await runAncestralCommand(['replay','-','--format','fasta'],premature),1);
  assert.equal(premature.output(),'');assert.match(premature.errors(),/Explicitly reconstruct-fitted/);
  const reconstruction=io(content);assert.equal(await runAncestralCommand(['reconstruct-fitted','-'],reconstruction),0,reconstruction.errors());
  const linked=await replayFittedAncestralExperiment(reconstruction.output());
  assert.equal(linked.branchFitResultId,fit.record.resultId);assert.equal(linked.record.method.id,'jc69-fitted-ancestral');
  assert.equal(serializeAnalysisRecord(linked.branchFit.record),serializeAnalysisRecord(fit.record));
  const fasta=io(reconstruction.output());assert.equal(await runAncestralCommand(['replay','-','--format','fasta'],fasta),0,fasta.errors());
  assert.match(fasta.output(),/>n0 conditional-JC69/);
  const noProjection=io(reconstruction.output());assert.equal(await runAncestralCommand(['replay','-','--format','tsv'],noProjection),1);
  assert.equal(noProjection.output(),'');assert.match(noProjection.errors(),/no branch-fit TSV export/);
},25000);

test('native fit-rooted reads exact source bytes and preserves the canonical complete inferred-tree/root lineage',async()=>{
  const fasta=['A','B','C','D'].map((id,index)=>`>${id} original header\n${'A'.repeat(index*5)}${'G'.repeat(index+1)}${'A'.repeat(40-index*5-index-1)}`).join('\n');
  const original=await createAlignedPhylogenyExperiment({name:'Synthetic native rooted fit',kind:'demo',reference:'Explicit synthetic alignment',fasta},{distance:'jc69',bootstrap:0});
  const rooted=await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(original.record),{
    outgroup:['A'],fractionFromOutgroup:.25,dateIndependent:true,evidence:'Prespecified synthetic outgroup',
  });
  const source='\uFEFF'+serializeAnalysisRecord(rooted.record)+'\r\n',streams=io(source),license='Synthetic CC0 fixture';
  let received='';
  assert.equal(await runAncestralCommand(['fit-rooted','-','--license',license],{...streams,
    execute:(job,signal,progress)=>{received=job.input.text;return runAncestralJob(job,signal,progress);},
  }),0,streams.errors());
  assert.equal(received,source,'Native decoding must not drop a source BOM or trailing newline');
  const fit=await replayJc69BranchFitExperiment(streams.output());
  assert.deepEqual(fit.source,{kind:'rooted-nj',content:serializeAnalysisRecord(rooted.record),license});
  assert.equal(fit.rootedResultId,rooted.record.resultId);assert.equal(fit.unrootedResultId,original.record.resultId);
  const linked=io(streams.output());assert.equal(await runAncestralCommand(['reconstruct-fitted','-'],linked),0,linked.errors());
  const reconstruction=await replayFittedAncestralExperiment(linked.output());
  assert.equal(reconstruction.rootedResultId,rooted.record.resultId);assert.equal(reconstruction.unrootedResultId,original.record.resultId);
  assert.deepEqual(reconstruction.branchFit.source,fit.source);
},25000);

test('native fit replay rejects a rehashed false likelihood, cancels its worker and never overwrites an existing file',async()=>{
  const first=await runAncestralJob({operation:'fit-branches',input:{name:'synthetic.json',text:dataset}});
  const record=await parseAnalysisRecord(first.content);
  const field=Object.values(record.fields).find(field=>field.value&&typeof field.value==='object'&&!Array.isArray(field.value)&&'fittedLogLikelihood' in field.value);
  assert.ok(field&&field.value&&typeof field.value==='object');(field.value as {fittedLogLikelihood:number}).fittedLogLikelihood+=1;
  const changed=await createAnalysisRecord({...record,inputs:record.inputs.map(({sha256:_sha,...source})=>source)});
  const rejected=io(serializeAnalysisRecord(changed));assert.equal(await runAncestralCommand(['reconstruct-fitted','-'],rejected),1);
  assert.equal(rejected.output(),'');assert.match(rejected.errors(),/differ|recomput|match/i);
  const controller=new AbortController();let started=false;
  await assert.rejects(runAncestralJob({operation:'fit-branches',input:{name:'synthetic.json',text:dataset}},controller.signal,()=>{
    started=true;controller.abort();
  }),{name:'AbortError'});assert.equal(started,true);
  const existing=io(dataset);assert.equal(await runAncestralCommand(['fit-branches','-','--output',fileURLToPath(new URL('../../../../AGENTS.md',import.meta.url))],existing),1);
  assert.equal(existing.output(),'');assert.match(existing.errors(),/Output already exists/);
},20000);
