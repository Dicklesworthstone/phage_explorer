import { it } from 'bun:test';
import assert from 'node:assert/strict';
import { CodonSelectionSession } from './CodonSelectionSession';
import { CODON_SELECTION_LIMITS, exportCodonProjectionTsv, type CodonAlignmentInput, type CodonProjectionRequest } from '../../../core/src/analysis/codon-selection';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { readLocalTextFile } from '../utils/fileSystem';
const fixture = (): CodonAlignmentInput => ({ format:'phage-explorer-codon-alignment',version:1,name:'Native worker fixture',
  source:{kind:'demo',description:'Ten codons, one synonymous and one nonsynonymous difference',reference:'Hand-derived',license:'CC0'},
  alignment:{fasta:'>a\n'+'GCT'.repeat(10)+'\n>b\nGCCGAT'+'GCT'.repeat(8),homologousCodons:true,orientation:'coding-5to3',frame:0,geneticCode:11,method:'By construction',reference:'Analytic fixture'} });
it('executes actual codon workers and replays their accepted numerical result',async()=>{
  const session=new CodonSelectionSession(()=>new Worker(new URL('./codon-selection.worker.ts',import.meta.url),{type:'module'}));session.activate();
  try{
    await session.run({kind:'analyze',input:fixture(),options:{windowCodons:2}});const accepted=session.getSnapshot().accepted;
    assert.equal(session.getSnapshot().error,null);assert.ok(accepted?.result);assert.ok(accepted.record);
    assert.ok(Math.abs(accepted.result.pairs[0].overall.synonymousSites-29/3)<1e-12);
    await session.run({kind:'import',content:serializeAnalysisRecord(accepted.record)});
    assert.equal(session.getSnapshot().error,null);assert.equal(session.getSnapshot().accepted?.verified,true);
    assert.deepEqual(session.getSnapshot().accepted?.result,accepted.result);
  }finally{session.deactivate();}
});
it('terminates a real multi-pair coding worker after numerical work begins',async()=>{
  const input=fixture();input.alignment.fasta=Array.from({length:16},(_,i)=>`>sample${i}\n${'GCTGCCGAT'.repeat(3000)}`).join('\n');
  const session=new CodonSelectionSession(()=>new Worker(new URL('./codon-selection.worker.ts',import.meta.url),{type:'module'}));session.activate();
  let started=false;const unsub=session.subscribe(()=>{if(session.getSnapshot().phase.endsWith('alignment codon 1025')){started=true;session.cancel();}});
  try{
    await session.run({kind:'analyze',input,options:{comparison:'all-pairs',windowCodons:1000}});
    assert.ok(started);assert.equal(session.getSnapshot().busy,false);assert.equal(session.getSnapshot().accepted,null);assert.equal(session.getSnapshot().error,null);
  }finally{unsub();session.deactivate();}
});

const projectionFixture = (): CodonProjectionRequest => ({
  name: 'Native projected coding alignment', source: fixture().source,
  alignment: { geneticCode: 11, method: 'Manually aligned proteins', reference: 'Synthetic known homology' },
  projection: { method: 'protein-cds-projection', version: 1, proteinFasta: '>a\nM-AQ\n>b\nMTAQ\n',
    codingFasta: '>b\nGTGACCGCCCAGTAG\n>a\nATGGCTCAATAA\n', initiation: 'complete-cds', terminalStop: 'omit' },
});
it('retains BOM and CRLF from both FASTA files through owned reads, actual projection workers and numerical replay', async () => {
  const session = new CodonSelectionSession(() => new Worker(new URL('./codon-selection.worker.ts', import.meta.url), {type:'module'}));
  session.activate();
  try {
    const request = projectionFixture();
    request.projection.proteinFasta = '\uFEFF' + request.projection.proteinFasta.replaceAll('\n', '\r\n');
    request.projection.codingFasta = '\uFEFF' + request.projection.codingFasta.replaceAll('\n', '\r\n');
    const proteinFile = new File([request.projection.proteinFasta], 'aligned-proteins.faa');
    const codingFile = new File([request.projection.codingFasta], 'coding-dna.fna');
    assert.equal(await session.run(async signal => {
      const [proteinFasta, codingFasta] = await Promise.all([
        readLocalTextFile(proteinFile, CODON_SELECTION_LIMITS.bytes, signal, true),
        readLocalTextFile(codingFile, CODON_SELECTION_LIMITS.bytes, signal, true),
      ]);
      return { kind: 'project', input: { ...request, projection: { ...request.projection, proteinFasta, codingFasta } } };
    }), true, session.getSnapshot().error ?? '');
    const projected = session.getSnapshot().accepted!;
    assert.deepEqual(projected.input.projection, request.projection);
    assert.equal(projected.input.version, 2); assert.equal(projected.record, null);
    assert.equal(projected.input.alignment.fasta, '>a\nATG---GCTCAA\n>b\nGTGACCGCCCAG\n');
    assert.match(exportCodonProjectionTsv(projected.input), /omitted-terminal-stop/);
    assert.equal(await session.run({kind:'analyze',input:projected.input,options:{windowCodons:2}}), true);
    const accepted = session.getSnapshot().accepted!;
    assert.equal(accepted.result!.pairs[0].overall.excluded.initiation, 1);
    assert.equal(await session.run({kind:'import',content:serializeAnalysisRecord(accepted.record!)}), true);
    const replay = session.getSnapshot().accepted!;
    assert.equal(replay.verified, true); assert.deepEqual(replay.input.projection, request.projection);
    assert.equal(replay.record!.resultId, accepted.record!.resultId); assert.deepEqual(replay.result, accepted.result);
    const mismatch = projectionFixture(); mismatch.projection.codingFasta = mismatch.projection.codingFasta.replace('GCT', 'GAT');
    assert.equal(await session.run({kind:'project',input:mismatch}), false);
    assert.match(session.getSnapshot().error!, /Translation mismatch/);
    assert.equal(session.getSnapshot().accepted, replay);
  } finally { session.deactivate(); }
});
it('cancels actual projection work without publishing a partial or late coding alignment', async () => {
  const session = new CodonSelectionSession(() => new Worker(new URL('./codon-selection.worker.ts', import.meta.url), {type:'module'}));
  session.activate(); let started = false;
  try {
    assert.equal(await session.run({kind:'load',input:fixture()}), true);
    const accepted = session.getSnapshot().accepted;
    const request = projectionFixture(); request.projection.initiation = 'elongation';
    request.projection.proteinFasta = '>a\n'+'A'.repeat(30000)+'\n>b\n'+'A'.repeat(30000);
    request.projection.codingFasta = '>a\n'+'GCT'.repeat(30000)+'\n>b\n'+'GCT'.repeat(30000);
    const unsubscribe = session.subscribe(() => {
      if (session.getSnapshot().phase === 'Projecting protein 1/2, alignment column 1025') { started = true; session.cancel(); }
    });
    try { assert.equal(await session.run({kind:'project',input:request}), false); }
    finally { unsubscribe(); }
    assert.ok(started); assert.equal(session.getSnapshot().busy, false);
    assert.equal(session.getSnapshot().accepted, accepted); assert.equal(session.getSnapshot().error, null);
  } finally { session.deactivate(); }
});
