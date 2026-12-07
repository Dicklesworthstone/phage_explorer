import {describe,it} from 'bun:test';
import assert from 'node:assert/strict';
import {serializeAnalysisRecord,parseAnalysisRecord,createAnalysisRecord} from '../../../core/src/analysis-result';
import {executeTemporalRequest,temporalSkylineRequest,TemporalSignalSession,type TemporalRequest,type TemporalWorker,type TemporalMessage} from './TemporalSignalSession';
import {replaySavedResearch} from '../db/research-storage';
import {exportSkylineTsv} from '../../../core/src/analysis/coalescent-skyline';
import type {TemporalDataset} from '../../../core/src/analysis/temporal-signal';

function deferred<T>(){let resolve!:(value:T)=>void;let reject!:(reason:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
async function flush(){for(let i=0;i<12;i++)await Promise.resolve();}
class FakeWorker implements TemporalWorker {
  onmessage:TemporalWorker['onmessage']=null;onerror:TemporalWorker['onerror']=null;onmessageerror:TemporalWorker['onmessageerror']=null;
  terminated=false;request:TemporalRequest|null=null;
  postMessage(request:TemporalRequest){this.request=request;}
  terminate(){this.terminated=true;}
  send(message:TemporalMessage){this.onmessage?.({data:message} as MessageEvent<TemporalMessage>);}
}
function sessionFixture(){const workers:FakeWorker[]=[];const session=new TemporalSignalSession(()=>{const worker=new FakeWorker();workers.push(worker);return worker;});session.activate();return {session,workers};}
async function acceptExample(session:TemporalSignalSession,workers:FakeWorker[]){const task=session.run({kind:'example'});await flush();const value=await executeTemporalRequest({kind:'example'});workers.at(-1)!.send({kind:'result',value});await task;return value;}

describe('temporal worker operations',()=>{
  it('separates loading from analysis and never silently substitutes example input',async()=>{
    const loaded=await executeTemporalRequest({kind:'example'});assert.equal(loaded.record,null);assert.equal(loaded.result,null);assert.equal(loaded.dataset.source.kind,'demo');
    const calculated=await executeTemporalRequest({kind:'analyze',dataset:loaded.dataset,options:{seed:0}});
    assert.ok(Math.abs(calculated.result!.regression!.slope-.01)<1e-12);assert.equal(calculated.options.seed,0);
    await assert.rejects(executeTemporalRequest({kind:'import',content:'not json'}));
    await assert.rejects(executeTemporalRequest({kind:'other'} as never),/Unsupported/);
  });
  it('imports Newick and keyed collection metadata through the production parser',async()=>{
    const sample=await executeTemporalRequest({kind:'example'});const {samples:_samples,...dataset}=sample.dataset;
    const loaded=await executeTemporalRequest({kind:'prepare',dataset,sampleTable:'sampleId,collectionDate,dateSource\nD,2003.0,archive\nB,2001.0,archive\nA,2000.0,archive\nC,2002.0,archive'});
    assert.deepEqual(loaded.dataset.samples.map(s=>s.id),['D','B','A','C']);assert.equal(loaded.result,null);
    const calculated=await executeTemporalRequest({kind:'analyze',dataset:loaded.dataset,options:{}});
    assert.equal(calculated.result!.randomization!.tailFraction,1/24);
  });
  it('round-trips accepted datasets and recomputes saved diagnostics with identical IDs',async()=>{
    const example=await executeTemporalRequest({kind:'example'});
    const imported=await executeTemporalRequest({kind:'import',content:JSON.stringify(example.dataset)});
    assert.deepEqual(imported.dataset,example.dataset);
    const fit=await executeTemporalRequest({kind:'analyze',dataset:imported.dataset,options:{permutationScheme:'within-groups'}});
    const restored=await executeTemporalRequest({kind:'import',content:'\uFEFF'+serializeAnalysisRecord(fit.record!)});
    assert.equal(restored.verified,true);assert.deepEqual(restored.result,fit.result);assert.equal(restored.record!.resultId,fit.record!.resultId);
  });
  it('rejects internally rehashed false output and bounded oversized records',async()=>{
    const example=await executeTemporalRequest({kind:'example'}),fit=await executeTemporalRequest({kind:'analyze',dataset:example.dataset,options:{}});
    const record=await parseAnalysisRecord(serializeAnalysisRecord(fit.record!));(record.fields.regression.value as Record<string,unknown>).slope=123;
    const forged=await createAnalysisRecord({...record,inputs:record.inputs.map(({sha256:_sha,...input})=>input)});
    await assert.rejects(executeTemporalRequest({kind:'import',content:serializeAnalysisRecord(forged)}),/Fresh temporal diagnostic differs/);
    await assert.rejects(executeTemporalRequest({kind:'import',content:' '.repeat(10*1024*1024+1)}),/limit/);
  });
});

describe('private temporal workspace lifecycle',()=>{
  it('reports actual acceptance to the saved library and preserves evidence on rejected or cancelled restore',async()=>{
    const f=sessionFixture();await acceptExample(f.session,f.workers);const prior=f.session.getSnapshot().accepted;
    const restore=(signal:AbortSignal)=>replaySavedResearch(signal,{run:()=>f.session.run({kind:'import',content:'saved record'}),
      cancel:f.session.cancel,error:()=>f.session.getSnapshot().error});
    const failed=restore(new AbortController().signal),rejected=assert.rejects(failed,/Original parent changed/);await flush();
    f.workers[1].send({kind:'error',message:'Original parent changed'});await rejected;
    assert.strictEqual(f.session.getSnapshot().accepted,prior);
    const controller=new AbortController(),pending=restore(controller.signal),cancelled=assert.rejects(pending,{name:'AbortError'});await flush();
    const late=f.workers[2].onmessage!;controller.abort();await cancelled;
    late({data:{kind:'result',value:{...prior!,verified:true}}} as MessageEvent<TemporalMessage>);
    assert.strictEqual(f.session.getSnapshot().accepted,prior);assert.equal(f.workers[2].terminated,true);
    const accepted=f.session.run({kind:'example'});await flush();f.workers[3].send({kind:'result',value:prior!});assert.equal(await accepted,true);
    f.session.deactivate();assert.equal(await f.session.run({kind:'example'}),false);
  });
  it('does not allocate workers while inactive and terminates each successful worker',async()=>{
    let count=0;const session=new TemporalSignalSession(()=>{count++;return new FakeWorker();});await session.run({kind:'example'});assert.equal(count,0);
    const f=sessionFixture();await acceptExample(f.session,f.workers);assert.equal(f.workers[0].terminated,true);assert.equal(f.session.getSnapshot().busy,false);
  });
  it('snapshots submitted settings before any asynchronous wait',async()=>{
    const f=sessionFixture(),loaded=await executeTemporalRequest({kind:'example'});
    const request:TemporalRequest={kind:'analyze',dataset:loaded.dataset,options:{seed:1}};
    const task=f.session.run(request);request.options.seed=7;await flush();
    assert.equal((f.workers[0].request as Extract<TemporalRequest,{kind:'analyze'}>).options.seed,1);
    f.session.cancel();await task;
  });
  it('cancels an unresolved file read immediately without launching computation',async()=>{
    const f=sessionFixture(),file=deferred<TemporalRequest>();const task=f.session.run(file.promise);f.session.cancel();await task;
    assert.equal(f.workers.length,0);assert.equal(f.session.getSnapshot().busy,false);
    file.resolve({kind:'example'});await flush();assert.equal(f.workers.length,0);
  });
  it('a late rejected file read cannot overwrite or unlock a newer job',async()=>{
    const f=sessionFixture(),file=deferred<TemporalRequest>();const old=f.session.run(file.promise);
    const fresh=f.session.run({kind:'example'});await old;await flush();file.reject(new Error('old read failed'));await flush();
    assert.equal(f.session.getSnapshot().busy,true);assert.equal(f.session.getSnapshot().error,null);
    f.workers[0].send({kind:'result',value:await executeTemporalRequest({kind:'example'})});await fresh;assert.equal(f.session.getSnapshot().error,null);
  });
  it('cancels running work, ignores stale progress/results, and preserves accepted data',async()=>{
    const f=sessionFixture();await acceptExample(f.session,f.workers);const prior=f.session.getSnapshot().accepted;
    const task=f.session.run({kind:'example'});await flush();const worker=f.workers[1];f.session.cancel();await task;
    assert.equal(worker.terminated,true);worker.send({kind:'progress',phase:'obsolete'});worker.send({kind:'result',value:{...prior!,verified:true}});
    assert.strictEqual(f.session.getSnapshot().accepted,prior);assert.equal(f.session.getSnapshot().phase,'');assert.match(f.session.getSnapshot().notice!,/cancelled/);
  });
  it('worker errors, decode failures and malformed messages settle with accepted evidence intact',async()=>{
    const f=sessionFixture();await acceptExample(f.session,f.workers);const prior=f.session.getSnapshot().accepted;
    for(const kind of ['error','decode','invalid','reported']){
      const task=f.session.run({kind:'example'});await flush();const worker=f.workers.at(-1)!;
      if(kind==='error')worker.onerror?.({} as ErrorEvent);else if(kind==='decode')worker.onmessageerror?.({} as MessageEvent);
      else if(kind==='reported')worker.send({kind:'error',message:'Invalid date'});else worker.send({kind:'invalid'} as never);
      await task;assert.strictEqual(f.session.getSnapshot().accepted,prior);assert.equal(f.session.getSnapshot().busy,false);assert.ok(f.session.getSnapshot().error);assert.equal(worker.terminated,true);
    }
  });
  it('handles worker construction and postMessage failures without orphaned busy state',async()=>{
    const failed=new TemporalSignalSession(()=>{throw new Error('No worker');});failed.activate();await failed.run({kind:'example'});assert.match(failed.getSnapshot().error!,/No worker/);assert.equal(failed.getSnapshot().busy,false);
    const worker=new FakeWorker();worker.postMessage=()=>{throw new Error('Could not clone');};const session=new TemporalSignalSession(()=>worker);session.activate();await session.run({kind:'example'});
    assert.equal(worker.terminated,true);assert.match(session.getSnapshot().error!,/clone/);
  });
  it('deactivation stops computation and reactivation cannot accept an old completion',async()=>{
    const f=sessionFixture();const old=f.session.run({kind:'example'});await flush();f.session.deactivate();await old;f.session.activate();
    const fresh=f.session.run({kind:'example'});await flush();const value=await executeTemporalRequest({kind:'example'});
    f.workers[0].send({kind:'result',value});assert.equal(f.session.getSnapshot().accepted,null);assert.equal(f.session.getSnapshot().busy,true);
    f.workers[1].send({kind:'result',value});await fresh;assert.ok(f.session.getSnapshot().accepted);assert.equal(f.session.getSnapshot().busy,false);
  });
  it('a successful replacement dataset clears only the obsolete result',async()=>{
    const f=sessionFixture();const loaded=await acceptExample(f.session,f.workers);
    const fit=await executeTemporalRequest({kind:'analyze',dataset:loaded.dataset,options:{}});
    const calculating=f.session.run({kind:'analyze',dataset:loaded.dataset,options:{}});await flush();f.workers.at(-1)!.send({kind:'result',value:fit});await calculating;
    assert.ok(f.session.getSnapshot().accepted?.record);
    await acceptExample(f.session,f.workers);assert.equal(f.session.getSnapshot().accepted!.result,null);assert.equal(f.session.getSnapshot().accepted!.record,null);
  });
  it('supports synchronous worker replies and reentrant cancellation from a progress listener',async()=>{
    const value=await executeTemporalRequest({kind:'example'});const worker=new FakeWorker();worker.postMessage=()=>worker.send({kind:'result',value});
    const session=new TemporalSignalSession(()=>worker);session.activate();await session.run({kind:'example'});assert.equal(session.getSnapshot().accepted?.dataset.name,value.dataset.name);
    const f=sessionFixture();f.session.subscribe(()=>{if(f.session.getSnapshot().phase==='cancel now')f.session.cancel();});
    const task=f.session.run({kind:'example'});await flush();f.workers[0].send({kind:'progress',phase:'cancel now'});await task;
    assert.equal(f.workers[0].terminated,true);assert.equal(f.session.getSnapshot().accepted,null);
  });
});

async function acceptRequest(f:ReturnType<typeof sessionFixture>,request:TemporalRequest) {
  const task=f.session.run(request);await flush();
  const value=await executeTemporalRequest(request);f.workers.at(-1)!.send({kind:'result',value});await task;return value;
}
describe('strict-clock worker and workspace integration',()=>{
  it('fits the supplied branch chronology and keeps it distinct from a regression result',async()=>{
    const loaded=await executeTemporalRequest({kind:'example'});
    const work=await executeTemporalRequest({kind:'date',dataset:loaded.dataset,options:{}});
    assert.equal(work.record,null);assert.equal(work.result,null);
    assert.equal(work.dating!.status,'fitted');assert.ok(Math.abs(work.dating!.rate-.01)<1e-12);
    assert.ok(Math.abs(work.dating!.rootDate!-1998)<1e-8);assert.equal(work.dating!.nodes.length,7);
    assert.equal(work.datingRecord!.method.id,'fixed-root-strict-clock-dating');assert.equal(work.datingRecord!.fields.dating.kind,'demo');
  });
  it('replays a standalone dated-tree record through the real solver and preserves identity',async()=>{
    const loaded=await executeTemporalRequest({kind:'example'});loaded.dataset.source.kind='local';
    loaded.dataset.samples[1].collectionDate={lower:2000.5,upper:2002.5};
    const original=await executeTemporalRequest({kind:'date',dataset:loaded.dataset,options:{}});
    const replay=await executeTemporalRequest({kind:'import',content:serializeAnalysisRecord(original.datingRecord!)});
    assert.equal(replay.verified,true);assert.deepEqual(replay.dating,original.dating);
    assert.equal(replay.datingRecord!.resultId,original.datingRecord!.resultId);
    assert.ok(Math.abs(replay.dating!.nodes.find(n=>n.label==='B')!.date-2001)<1e-8);
  });
  it('rejects internally rehashed false dated evidence rather than installing it',async()=>{
    const loaded=await executeTemporalRequest({kind:'example'});
    const fit=await executeTemporalRequest({kind:'date',dataset:loaded.dataset,options:{}});
    const forged=structuredClone(fit.datingRecord!);
    (forged.fields.dating.value as Record<string,unknown>).rootDate=1234;
    const signed=await createAnalysisRecord({...forged,inputs:forged.inputs.map(({sha256:_sha,...input})=>input)});
    await assert.rejects(executeTemporalRequest({kind:'import',content:serializeAnalysisRecord(signed)}),/Fresh strict-clock dating differs/);
  });
  it('retains separate diagnostics and dating evidence only for identical full input datasets',async()=>{
    const f=sessionFixture(),loaded=await acceptExample(f.session,f.workers);
    const diagnostic=await acceptRequest(f,{kind:'analyze',dataset:loaded.dataset,options:{seed:7,excludedSamples:['D']}});
    const dated=await acceptRequest(f,{kind:'date',dataset:loaded.dataset,options:{}});
    assert.equal(f.session.getSnapshot().accepted!.record!.resultId,diagnostic.record!.resultId);
    assert.equal(f.session.getSnapshot().accepted!.options.seed,7);
    assert.equal(f.session.getSnapshot().accepted!.dating!.exactTips,4,'diagnostic exclusions must not prune the dated tree');
    await acceptRequest(f,{kind:'analyze',dataset:loaded.dataset,options:{seed:12}});
    assert.equal(f.session.getSnapshot().accepted!.datingRecord!.resultId,dated.datingRecord!.resultId);
    const different=structuredClone(loaded.dataset);different.name='A different input identity';
    await acceptRequest(f,{kind:'analyze',dataset:different,options:{}});
    assert.equal(f.session.getSnapshot().accepted!.dating,undefined);
    await acceptRequest(f,{kind:'date',dataset:loaded.dataset,options:{}});
    assert.equal(f.session.getSnapshot().accepted!.record,null);
    f.session.deactivate();
  });
  it('explicit replacement input clears both result families, even when input contents are identical',async()=>{
    const f=sessionFixture(),loaded=await acceptExample(f.session,f.workers);
    await acceptRequest(f,{kind:'date',dataset:loaded.dataset,options:{}});
    await acceptRequest(f,{kind:'import',content:JSON.stringify(loaded.dataset)});
    assert.equal(f.session.getSnapshot().accepted!.dating,undefined);assert.equal(f.session.getSnapshot().accepted!.record,null);
    f.session.deactivate();
  });
  it('cancels pending dating and ignores a late computed tree without changing accepted evidence',async()=>{
    const f=sessionFixture(),loaded=await acceptExample(f.session,f.workers);
    const dated=await acceptRequest(f,{kind:'date',dataset:loaded.dataset,options:{}}),before=f.session.getSnapshot().accepted;
    const task=f.session.run({kind:'date',dataset:loaded.dataset,options:{minimumRate:.02}});await flush();
    const worker=f.workers.at(-1)!;f.session.cancel();await task;
    worker.send({kind:'result',value:dated});worker.send({kind:'progress',phase:'Obsolete fit'});
    assert.strictEqual(f.session.getSnapshot().accepted,before);assert.equal(worker.terminated,true);
    assert.equal(f.session.getSnapshot().busy,false);f.session.deactivate();
  });
  it('snapshots submitted dating constraints and rejects missing-date replacement fits',async()=>{
    const f=sessionFixture(),loaded=await acceptExample(f.session,f.workers);
    const request:TemporalRequest={kind:'date',dataset:loaded.dataset,options:{minimumRate:.001}};
    const task=f.session.run(request);request.options.minimumRate=.02;await flush();
    assert.equal((f.workers.at(-1)!.request as Extract<TemporalRequest,{kind:'date'}>).options.minimumRate,.001);
    f.session.cancel();await task;
    const invalid=structuredClone(loaded.dataset);invalid.samples[0].collectionDate=null;
    await assert.rejects(executeTemporalRequest({kind:'date',dataset:invalid,options:{}}),/Every dated-tree tip/);
    f.session.deactivate();
  });
  it('keeps rate-bound and unresolved outcomes explicit through saved-record replay',async()=>{
    const loaded=await executeTemporalRequest({kind:'example'});
    const bound=await executeTemporalRequest({kind:'date',dataset:loaded.dataset,options:{minimumRate:.02}});
    assert.equal(bound.dating!.status,'rate-boundary');assert.deepEqual(bound.dating!.nodes,[]);
    const restored=await executeTemporalRequest({kind:'import',content:serializeAnalysisRecord(bound.datingRecord!)});
    assert.equal(restored.dating!.rootDate,null);assert.equal(restored.verified,true);
    loaded.dataset.tree.newick='((A:.001,B:.001):.001,(C:.1,D:.5):.001);';
    const incomplete=await executeTemporalRequest({kind:'date',dataset:loaded.dataset,options:{maxIterations:1}});
    assert.equal(incomplete.dating!.status,'unresolved');assert.equal(incomplete.dating!.certificate.converged,false);
  });
});

function skylineDataset():TemporalDataset {
  return {format:'phage-explorer-temporal-signal',version:1,name:'Hand-derived serial quartet',
    source:{kind:'local',description:'Synthetic branch and date arithmetic, not empirical measurements',reference:null,license:'CC0 fixture'},
    tree:{newick:'((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;',units:'substitutions/site',inferredWithoutDates:true,
      method:'Independent arithmetic fixture',rooting:'Prespecified synthetic root',alignmentProvenance:'Synthetic branches at 0.01 substitutions/site/year'},
    samples:['A','B','C','D'].map((id,index)=>({id,accession:null,collectionDate:2000+2*index,
      dateSource:'Synthetic exact decimal year',permutationGroup:null}))};
}

describe('conditional skyline worker and parent ownership',()=>{
  it('computes the independently known serial exposures and replays the complete accepted child',async()=>{
    const dated=await executeTemporalRequest({kind:'date',dataset:skylineDataset(),options:{}});
    const phases:string[]=[];
    const skyline=await executeTemporalRequest(temporalSkylineRequest(dated,{eventsPerGroup:1}),phase=>phases.push(phase));
    assert.deepEqual(skyline.skyline!.groups.map(group=>group.populationScaleYears),[5,7,8]);
    assert.equal(skyline.skyline!.totalLineagePairYears,20);assert.equal(skyline.skyline!.coalescentEvents,3);
    assert.equal(skyline.skyline!.units,'years');assert.equal(skyline.skyline!.scale,'Ne-times-generation-time');
    assert.deepEqual(skyline.datingRecord,dated.datingRecord);assert.equal(skyline.skylineRecord!.fields.skyline.kind,'fitted-estimate');
    assert.ok(phases.some(phase=>phase.includes('Verifying the complete dated-tree parent')));
    const replay=await executeTemporalRequest({kind:'import',content:'\uFEFF'+serializeAnalysisRecord(skyline.skylineRecord!)});
    assert.equal(replay.verified,true);assert.deepEqual(replay.skyline,skyline.skyline);
    assert.deepEqual(replay.dating,dated.dating);assert.equal(replay.skylineRecord!.resultId,skyline.skylineRecord!.resultId);
    const rows=exportSkylineTsv(replay.skylineRecord!).trim().split('\n').map(row=>row.split('\t'));
    assert.deepEqual(rows.slice(1).map(row=>row[7]),['5','7','8']);
    assert.equal(rows[1][10],dated.datingRecord!.resultId);assert.equal(rows[1][11],skyline.skylineRecord!.resultId);
  });
  it('carries explicit conditional support through worker creation, complete restore and replacement',async()=>{
    const f=sessionFixture(),dated=await acceptRequest(f,{kind:'date',dataset:skylineDataset(),options:{}});
    const settings={eventsPerGroup:2,supportDeviance:2};
    const request=temporalSkylineRequest(dated,settings),pending=f.session.run(request);await flush();
    settings.supportDeviance=4;
    const captured=f.workers.at(-1)!.request as Extract<TemporalRequest,{kind:'skyline'}>;
    assert.equal(captured.options.supportDeviance,2);
    const child=await executeTemporalRequest(captured);
    f.workers.at(-1)!.send({kind:'result',value:child});assert.equal(await pending,true);
    assert.equal(child.skylineRecord!.method.version,'2.0.0');
    const group=child.skyline!.groups[0];
    assert.ok(Math.abs(group.likelihoodSupport!.lowerScaleYears!-6*.4241463687751388)<1e-10);
    assert.ok(Math.abs(group.likelihoodSupport!.upperScaleYears!-6*3.3144458236686757)<1e-10);
    const restored=await acceptRequest(f,{kind:'import',content:serializeAnalysisRecord(child.skylineRecord!)});
    assert.equal(restored.verified,true);assert.deepEqual(restored.skyline,child.skyline);
    assert.deepEqual(restored.datingRecord,dated.datingRecord);
    const narrower=await acceptRequest(f,temporalSkylineRequest(restored,{eventsPerGroup:2,supportDeviance:.5}));
    assert.notEqual(narrower.skylineRecord!.resultId,restored.skylineRecord!.resultId);
    assert.equal(narrower.datingRecord!.resultId,dated.datingRecord!.resultId);
    assert.ok(narrower.skyline!.groups[0].likelihoodSupport!.upperScaleYears!<group.likelihoodSupport!.upperScaleYears!);
    f.session.deactivate();
  });
  it('rejects rehashed false group estimates and false embedded dating without replacing the accepted skyline',async()=>{
    const f=sessionFixture(),dated=await acceptRequest(f,{kind:'date',dataset:skylineDataset(),options:{}});
    await acceptRequest(f,temporalSkylineRequest(dated,{}));const before=f.session.getSnapshot().accepted!;
    for(const parentChanged of [false,true]) {
      const forged=structuredClone(before.skylineRecord!);
      if(parentChanged) {
        const parent=structuredClone(before.datingRecord!);
        (parent.fields.dating.value as Record<string,unknown>).rootDate=1900;
        forged.inputs[0].data=JSON.parse(serializeAnalysisRecord(await createAnalysisRecord({...parent,
          inputs:parent.inputs.map(({sha256:_sha,...input})=>input)})));
      } else {
        const result=forged.fields.skyline.value as unknown as {groups:{populationScaleYears:number}[]};
        result.groups[0].populationScaleYears=999;
      }
      const signed=await createAnalysisRecord({...forged,inputs:forged.inputs.map(({sha256:_sha,...input})=>input)});
      const request:TemporalRequest={kind:'import',content:serializeAnalysisRecord(signed)};
      const work=f.session.run(request);await flush();
      await assert.rejects(executeTemporalRequest(request),/differs|differ/i);
      f.workers.at(-1)!.send({kind:'error',message:'Saved result differs from its numerical replay.'});
      assert.equal(await work,false);assert.strictEqual(f.session.getSnapshot().accepted,before);
    }
    f.session.deactivate();
  });
  it('retains descendants only while their exact accepted dating parent remains the same',async()=>{
    const f=sessionFixture(),dataset=skylineDataset();
    const diagnostic=await acceptRequest(f,{kind:'analyze',dataset,options:{seed:9}});
    await acceptRequest(f,{kind:'date',dataset,options:{}});
    const dated=f.session.getSnapshot().accepted!;
    await acceptRequest(f,temporalSkylineRequest(dated,{eventsPerGroup:2}));
    const child=f.session.getSnapshot().accepted!;
    assert.equal(child.record!.resultId,diagnostic.record!.resultId);assert.equal(child.options.seed,9);
    assert.deepEqual(child.skyline!.groups.map(group=>group.populationScaleYears),[6,8]);
    await acceptRequest(f,{kind:'analyze',dataset,options:{seed:10}});
    assert.equal(f.session.getSnapshot().accepted!.skylineRecord!.resultId,child.skylineRecord!.resultId);
    await acceptRequest(f,{kind:'date',dataset,options:{}});
    assert.equal(f.session.getSnapshot().accepted!.skylineRecord!.resultId,child.skylineRecord!.resultId);
    await acceptRequest(f,{kind:'date',dataset,options:{rateMode:'fixed',fixedRate:.01,rateSource:'Explicit synthetic source'}});
    assert.equal(f.session.getSnapshot().accepted!.skyline,undefined);assert.equal(f.session.getSnapshot().accepted!.skylineRecord,undefined);
    assert.match(f.session.getSnapshot().notice!,/previous skyline was cleared/);
    await acceptRequest(f,temporalSkylineRequest(f.session.getSnapshot().accepted!,{}));
    await acceptRequest(f,{kind:'import',content:serializeAnalysisRecord(f.session.getSnapshot().accepted!.datingRecord!)});
    assert.equal(f.session.getSnapshot().accepted!.skylineRecord,undefined,'explicit parent import replaces its former descendants');
    f.session.deactivate();
  });
  it('cancels and retires skyline work without accepting a late result for an older source',async()=>{
    const f=sessionFixture(),dated=await acceptRequest(f,{kind:'date',dataset:skylineDataset(),options:{}});
    await acceptRequest(f,temporalSkylineRequest(dated,{}));const before=f.session.getSnapshot().accepted;
    const request=temporalSkylineRequest(dated,{eventsPerGroup:2}),pending=f.session.run(request);await flush();
    const worker=f.workers.at(-1)!,late=worker.onmessage!;
    f.session.cancel();assert.equal(await pending,false);assert.strictEqual(f.session.getSnapshot().accepted,before);
    assert.equal(worker.terminated,true);
    const fresh=await acceptRequest(f,{kind:'example'});
    late({data:{kind:'result',value:await executeTemporalRequest(request)}} as MessageEvent<TemporalMessage>);
    assert.deepEqual(f.session.getSnapshot().accepted,fresh);assert.equal(f.session.getSnapshot().accepted!.skylineRecord,undefined);
    f.session.deactivate();
  });
  it('retains zero-exposure unavailability and refuses unsupported chronologies and groupings',async()=>{
    const data=skylineDataset();data.tree.newick='((A:0,B:0)X:.01,C:0)R;';
    data.samples=data.samples.slice(0,3).map(sample=>({...sample,collectionDate:sample.id==='C'?2000:2001}));
    const dated=await executeTemporalRequest({kind:'date',dataset:data,options:{rateMode:'fixed',fixedRate:.01,rateSource:'Synthetic exact rate'}});
    const skyline=await executeTemporalRequest(temporalSkylineRequest(dated,{}));
    assert.equal(skyline.skyline!.zeroExposureGroups,2);assert.deepEqual(skyline.skyline!.groups.map(group=>group.populationScaleYears),[null,null]);
    assert.ok(exportSkylineTsv(skyline.skylineRecord!).split('\n').slice(1,3).every(row=>row.split('\t')[7]===''));
    const boundary=await executeTemporalRequest({kind:'date',dataset:skylineDataset(),options:{minimumRate:.02}});
    assert.throws(()=>temporalSkylineRequest(boundary,{}),/certified/);
    await assert.rejects(executeTemporalRequest({kind:'skyline',content:serializeAnalysisRecord(boundary.datingRecord!),options:{}}),/certified/);
    for(const eventsPerGroup of [0,1.5,128]) {
      await assert.rejects(executeTemporalRequest(temporalSkylineRequest(dated,{eventsPerGroup})),/integer from 1 to 127/);
    }
  });
});
