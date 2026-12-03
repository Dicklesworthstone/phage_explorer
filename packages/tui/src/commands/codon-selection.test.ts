import{describe,it}from'bun:test';import assert from'node:assert/strict';import{parseAnalysisRecord}from'../../../core/src/analysis-result';import{executeCodonSelectionJob,parseCodonSelectionCommand}from'./codon-selection';
import { mkdtemp, writeFile, readFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { runCodonSelectionCommand } from './codon-selection';
const fasta='>ref\nATGGCTGCTGCT\n>syn\nATGGCCGCTGCT\n>nonsyn\nATGGATGCTGCT\n';
const dataset=JSON.stringify({format:'phage-explorer-codon-alignment',version:1,name:'Synthetic codons',source:{kind:'demo',description:'fixture',reference:'fixture',license:'CC0'},
 alignment:{fasta,homologousCodons:true,orientation:'coding-5to3',frame:0,geneticCode:1,method:'manual synthetic alignment',reference:'known synthetic homology'}});
describe('codon-selection command',()=>{
 it('requires explicit coding/homology provenance and prevents canonical relabeling',()=>{
  const p=parseCodonSelectionCommand(['prepare','a.fa','--name','n','--source','s','--reference','r','--license','l','--alignment-method','m','--homology-reference','h','--genetic-code','1','--demo']);
  assert.equal(p?.operation,'prepare');assert.equal(p?.metadata?.geneticCode,1);assert.equal(p?.metadata?.kind,'demo');
  assert.throws(()=>parseCodonSelectionCommand(['analyze','d.json','--source','changed']),/cannot relabel/);
  assert.throws(()=>parseCodonSelectionCommand(['replay','r.json','--params','p.json']),/cannot override|Replay/);
 });
 it('computes conditional pairwise counts without converting dS=0 into a finite ratio',async()=>{
  const first=await executeCodonSelectionJob({operation:'analyze',input:{name:'d.json',text:dataset},params:JSON.stringify({comparison:'reference',referenceId:'ref',startCodon:0,endCodon:4,windowCodons:2,missing:'pairwise'})});
  const record=await parseAnalysisRecord(first.content);assert.equal(record.method.id,'aligned-codon-dnds');
  const result=record.fields.comparisons.value as any;assert.equal(result.pairs.length,2);assert.ok(result.pairs.some((p:any)=>p.overall.omega===null));
  assert.match(first.pairs,/descriptive pairwise estimate, NOT a selection test/);assert.match(first.windows,/start_codon\tend_codon/);
  const replay=await executeCodonSelectionJob({operation:'replay',input:{name:'saved.json',text:first.content}});
  assert.equal(replay.verified,true);assert.equal((await parseAnalysisRecord(replay.content)).resultId,record.resultId);
 });
 it('rejects a partial-codon gap instead of silently realigning frames',async()=>{
  const bad=JSON.parse(dataset);bad.alignment.fasta='>a\nATGGC-\n>b\nATGGCT\n';
  await assert.rejects(executeCodonSelectionJob({operation:'analyze',input:{name:'bad.json',text:JSON.stringify(bad)}}),/Partial-codon gap/);
 });
});

const projectionMetadata = ['--name','Projected local coding data','--source','Local supplied sequences','--reference','Manual fixture',
  '--license','CC0','--alignment-method','Known synthetic alignment','--homology-reference','Constructed matching columns','--genetic-code','11',
  '--initiation','complete-cds','--terminal-stop','omit'];
async function commandOutput(args: string[], stdin = '') {
  let stdout = '', stderr = '';
  const code = await runCodonSelectionCommand(args, { stdin: Readable.from([stdin]),
    stdout: new Writable({write(chunk,_encoding,done){stdout+=chunk.toString();done();}}),
    stderr: new Writable({write(chunk,_encoding,done){stderr+=chunk.toString();done();}}) });
  return {code,stdout,stderr};
}
describe('protein-guided coding input command', () => {
  it('validates projection-only options, source provenance and single-stdin ownership', () => {
    const command = parseCodonSelectionCommand(['project','proteins.fa','--cds','coding.fa',...projectionMetadata]);
    assert.equal(command?.operation,'project'); assert.equal(command?.projection?.initiation,'complete-cds');
    assert.throws(() => parseCodonSelectionCommand(['project','p.fa',...projectionMetadata]), /requires --cds/);
    assert.throws(() => parseCodonSelectionCommand(['project','-','--cds','-',...projectionMetadata]), /Only one/);
    assert.throws(() => parseCodonSelectionCommand(['analyze','d.json','--cds','coding.fa']), /projection options require/);
    assert.throws(() => parseCodonSelectionCommand(['project','p.fa','--cds','c.fa',...projectionMetadata,'--format','pairs']), /json, fasta or map/);
  });
  it('projects local FASTAs, exports source coordinates and runs the existing comparison/replay pipeline', async () => {
    const directory = await mkdtemp(join(tmpdir(),'phage-codon-project-'));
    const proteins = join(directory,'proteins.faa'), coding = join(directory,'coding.fna'), output = join(directory,'codons.json');
    await writeFile(proteins,'>a\nM-AQ\n>b\nMTAQ\n'); await writeFile(coding,'>b\nGTGACCGCCCAGTAG\n>a\nATGGCTCAATAA\n');
    const args = ['project',proteins,'--cds',coding,...projectionMetadata];
    const created = await commandOutput([...args,'--output',output]);
    assert.equal(created.code,0,created.stderr); assert.equal(created.stdout,'');
    const content = await readFile(output,'utf8'), input = JSON.parse(content);
    assert.equal(input.version,2); assert.equal(input.alignment.fasta,'>a\nATG---GCTCAA\n>b\nGTGACCGCCCAG\n');
    assert.equal(input.projection.codingFasta,await readFile(coding,'utf8'));
    if (process.platform !== 'win32') assert.equal((await lstat(output)).mode & 0o777,0o600);
    const existing = await commandOutput([...args,'--output',output]); assert.equal(existing.code,1); assert.match(existing.stderr,/already exists/);
    assert.equal(await readFile(output,'utf8'),content);
    const fasta = await commandOutput([...args,'--format','fasta']); assert.equal(fasta.code,0,fasta.stderr); assert.equal(fasta.stdout,input.alignment.fasta);
    const map = await commandOutput([...args,'--format','map']); assert.equal(map.code,0,map.stderr); assert.match(map.stdout,/omitted-terminal-stop/);
    const analyzed = await executeCodonSelectionJob({operation:'analyze',input:{name:'codons.json',text:content}});
    assert.match(analyzed.pairs,/initiation_excluded/);
    const record = await parseAnalysisRecord(analyzed.content);
    const replay = await executeCodonSelectionJob({operation:'replay',input:{name:'saved.json',text:analyzed.content}});
    assert.equal(replay.verified,true); assert.equal(replay.identity,record.resultId);
    const stdin = await commandOutput(['project','-','--cds',coding,...projectionMetadata],await readFile(proteins,'utf8'));
    assert.equal(stdin.code,0,stdin.stderr); assert.deepEqual(JSON.parse(stdin.stdout),input);
    const mismatch = await commandOutput(['project','-','--cds',coding,...projectionMetadata],'>a\nM-DQ\n>b\nMTAQ\n');
    assert.equal(mismatch.code,1); assert.equal(mismatch.stdout,''); assert.match(mismatch.stderr,/Translation mismatch/);
  });
});
