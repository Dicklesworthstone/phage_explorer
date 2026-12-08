import { describe,expect,test } from 'bun:test';
import { createAnalysisRecord,serializeAnalysisRecord,type AnalysisRecord } from '../analysis-result';
import { parseTemporalNewick } from './temporal-signal';
import { parseAncestralFasta,reconstructAncestors,type AncestralDataset } from './ancestral-reconstruction';
import { createAlignedPhylogenyExperiment } from './aligned-phylogeny';
import { rootAlignedPhylogenyExperiment } from './phylogeny-rooting';
import { createFittedAncestralExperiment,createJc69BranchFitExperiment,exportJc69BranchFitTsv,fitJc69Branches,
  replayFittedAncestralExperiment,replayJc69BranchFitExperiment,resolveJc69BranchFitOptions } from './phylogeny-likelihood-fit';

function dataset(fasta='>a\nAAAAAAAA\n>b\nAAAAAACC\n',newick='(a:0.1,b:0.3);'):AncestralDataset {
  return {format:'phage-explorer-ancestral',version:1,name:'Independent JC69 fixture',
    source:{kind:'local',description:'Explicit homologous test observations',reference:'Finite-state enumeration and analytic JC69',license:'CC0'},
    tree:{newick,units:'substitutions/site',method:'Supplied fixed topology',rooting:'Explicit supplied root, independent of nucleotide states'},
    alignment:{fasta,homologous:true,method:'Explicit fixture columns',reference:'No biological homology claim'}};
}
const MASKS:Record<string,number>={A:1,C:2,G:4,T:8,R:5,Y:10,S:6,W:9,K:12,M:3,B:14,D:13,H:11,V:7,N:15,'?':15,'-':15};
/** Independent oracle: enumerate EVERY node assignment, not a pruning recursion
 * or the production transition helper. Tiny trees only (at most seven nodes).
 */
function enumerateColumn(input:AncestralDataset,column:number):number {
  const rows=new Map(parseAncestralFasta(input.alignment.fasta).map(row=>[row.id,row.sequence]));
  const nodes:Array<{parent:number|null;length:number;mask:number}>=[];
  const visit=(node:ReturnType<typeof parseTemporalNewick>,parent:number|null)=>{
    const index=nodes.length;nodes.push({parent,length:node.length,mask:node.children.length?15:MASKS[rows.get(node.label!)![column-1]]});
    node.children.forEach(child=>visit(child,index));
  };
  visit(parseTemporalNewick(input.tree.newick),null);
  if(nodes.length>7)throw new Error('Enumeration oracle deliberately supports only tiny trees.');
  let likelihood=0;
  for(let assignment=0;assignment<4**nodes.length;assignment++){
    let code=assignment,probability=.25;const states:number[]=[];
    for(let i=0;i<nodes.length;i++){
      const state=code%4;code=Math.floor(code/4);states.push(state);
      if(!(nodes[i].mask&(1<<state))){probability=0;break;}
      if(nodes[i].parent!==null){const z=Math.exp(-4*nodes[i].length/3);
        probability*=states[nodes[i].parent!]===state?.25+.75*z:.25-.25*z;}
    }
    likelihood+=probability;
  }
  return Math.log(likelihood);
}
async function rehash(record:AnalysisRecord,change:(draft:AnalysisRecord)=>void):Promise<string> {
  const draft=structuredClone(record);change(draft);
  return serializeAnalysisRecord(await createAnalysisRecord({method:draft.method,
    inputs:draft.inputs.map(({sha256:_sha,...input})=>input),parameters:draft.parameters,seed:draft.seed,references:draft.references,fields:draft.fields}));
}

describe('conditional fixed-topology JC69 maximum-likelihood branch fitting',()=>{
  test('recovers the analytic two-tip optimum and preserves the nonidentifiable root fraction',()=>{
    const input=dataset(),result=fitJc69Branches(input),expected=-.75*Math.log(1-4*.25/3);
    expect(result.edges).toHaveLength(1);expect(result.edges[0].fittedLength).toBeCloseTo(expected,13);
    expect(result.rootConstraint).toEqual({kind:'degree-two',children:['n1','n2'],firstFraction:.25,fractionDefaulted:false});
    const root=parseTemporalNewick(result.fittedNewick);
    expect(root.children[0].length).toBeCloseTo(expected*.25,13);expect(root.children[1].length).toBeCloseTo(expected*.75,13);
    const oracle=Array.from({length:8},(_,i)=>enumerateColumn({...input,tree:{...input.tree,newick:result.fittedNewick}},i+1)).reduce((a,b)=>a+b,0);
    expect(result.fittedLogLikelihood).toBeCloseTo(oracle,12);
    expect(result.fittedLogLikelihood).toBeGreaterThan(result.originalLogLikelihood!);
    expect(result.stopReason).toBe('converged');
    for(let i=1;i<result.trace.length;i++)expect(result.trace[i].logLikelihood).toBeGreaterThanOrEqual(result.trace[i-1].logLikelihood);
  });

  test('matches independent enumeration for every pattern on a branching tree with ambiguity and zero edges',()=>{
    const input=dataset('>a\nARACTA\n>b\nACAGTA\n>c\nGTAGAA\n','((a:0,b:0.2):0.1,c:0.3);');
    const result=fitJc69Branches(input,{maxIterations:100,tolerance:1e-10});
    const fitted={...input,tree:{...input.tree,newick:result.fittedNewick}};
    for(const site of result.sites){
      const pattern=result.patterns[site.pattern!];
      expect(pattern.originalLogLikelihood!).toBeCloseTo(enumerateColumn(input,site.column),11);
      expect(pattern.fittedLogLikelihood).toBeCloseTo(enumerateColumn(fitted,site.column),11);
    }
    expect(result.fittedLogLikelihood).toBeGreaterThanOrEqual(result.originalLogLikelihood!);
    // Against a separate public ancestral producer, not the fitter's evaluator.
    expect(result.fittedLogLikelihood).toBeCloseTo(reconstructAncestors(fitted).logLikelihood!,10);
  });

  test('keeps exact repeated-pattern weights, all original coordinates and gap/ambiguity policies',()=>{
    const input=dataset('>a\nAAR-NCAA\n>b\nACAN?CAA\n');
    const complete=fitJc69Branches(input,{startColumn:2,endColumn:8,gapPolicy:'exclude-column'});
    expect(complete.sites.map(site=>site.column)).toEqual([2,3,4,5,6,7,8]);
    expect(complete.sites.map(site=>site.exclusion)).toEqual([null,null,'gap','all-missing',null,null,null]);
    expect(complete.analyzedColumns).toBe(5);expect(complete.excludedColumns).toBe(2);
    expect(complete.patterns.reduce((sum,pattern)=>sum+pattern.weight,0)).toBe(5);
    expect(complete.patterns.some(pattern=>pattern.observations==='11'&&pattern.weight===2)).toBe(true);
    const missing=fitJc69Branches(input,{startColumn:2,endColumn:8,gapPolicy:'missing'});
    expect(missing.sites[2].exclusion).toBe('all-missing');
    const fitted={...input,tree:{...input.tree,newick:complete.fittedNewick}};
    const oracle=complete.sites.filter(site=>site.pattern!==null).reduce((sum,site)=>sum+enumerateColumn(fitted,site.column),0);
    expect(complete.fittedLogLikelihood).toBeCloseTo(oracle,11);
  });

  test('distinguishes zero boundaries, upper bounds, flat edges and explicit impossible-start initialization',()=>{
    const identical=fitJc69Branches(dataset('>a\nAAAA\n>b\nAAAA\n'));
    expect(identical.edges[0].fittedLength).toBe(0);expect(identical.edges[0].boundary).toBe('zero');
    expect(identical.fittedLogLikelihood).toBeCloseTo(4*Math.log(.25),13);
    const saturated=fitJc69Branches(dataset('>a\nAAAA\n>b\nACGT\n'),{maxBranchLength:2});
    expect(saturated.edges[0].boundary).toBe('upper');expect(saturated.edges[0].fittedLength).toBe(2);
    const flat=fitJc69Branches(dataset('>a\nAAAA\n>b\nNNNN\n'));
    expect(flat.edges[0].flat).toBe(true);expect(flat.edges[0].fittedLength).toBe(.4);
    expect(flat.warnings.join(' ')).toContain('Every fitted edge');
    const impossible=fitJc69Branches(dataset(undefined,'(a:0,b:0);'));
    expect(impossible.originalLogLikelihood).toBeNull();expect(impossible.edges[0].startingLength).toBe(.01);
    expect(impossible.rootConstraint).toEqual({kind:'degree-two',children:['n1','n2'],firstFraction:.5,fractionDefaulted:true});
    expect(impossible.edges[0].fittedLength).toBeCloseTo(-.75*Math.log(2/3),12);
    expect(impossible.warnings.join(' ')).toContain('zero likelihood');
  });

  test('keeps a finite objective for subnormal original branches and bounds only the chosen starting region',()=>{
    const tiny=fitJc69Branches(dataset(undefined,'(a:5e-324,b:5e-324);'));
    expect(tiny.originalLogLikelihood).not.toBeNull();expect(tiny.originalLogLikelihood!).toBeLessThan(-1000);
    expect(tiny.fittedLogLikelihood).toBeCloseTo(fitJc69Branches(dataset()).fittedLogLikelihood,10);
    const clipped=fitJc69Branches(dataset(),{maxBranchLength:.1,positiveStart:.01});
    expect(clipped.edges[0].originalLength).toBe(.4);expect(clipped.edges[0].startingLength).toBe(.1);
    expect(clipped.edges[0].boundary).toBe('upper');expect(clipped.improvement!).toBeLessThan(0);
  });

  test('rejects root fractions or fitted positive limbs that binary64 cannot preserve',async()=>{
    for(const newick of ['(a:1,b:1e-300);','(a:5e-324,b:1000000);']){
      expect(()=>fitJc69Branches(dataset(undefined,newick))).toThrow('unrepresentable fraction');
    }
    // The original fraction is representable (Number.MIN_VALUE), but the
    // analytic fitted total .304... would round its positive first limb to0.
    const input=dataset(undefined,'(a:5e-324,b:1);');
    expect(()=>fitJc69Branches(input)).toThrow('root-limb underflow');
    await expect(createJc69BranchFitExperiment({kind:'ancestral',input})).rejects.toThrow('root-limb underflow');
    // An originally explicit endpoint root and a wholly zero fitted edge are
    // legitimate; neither is confused with losing a supplied positive limb.
    const endpoint=fitJc69Branches(dataset(undefined,'(a:0,b:0.4);'));
    expect(parseTemporalNewick(endpoint.fittedNewick).children[0].length).toBe(0);
    const collapsed=fitJc69Branches(dataset('>a\nAAAA\n>b\nAAAA\n'));
    expect(parseTemporalNewick(collapsed.fittedNewick).children.map(node=>node.length)).toEqual([0,0]);
  });

  test('preserves root-placement invariance without inventing two root-adjacent parameters',()=>{
    const fasta='>a\nAAAAAAAACCCC\n>b\nAAAAGGAACTCC\n>c\nAACAAAGGCCCT\n';
    const split=fitJc69Branches(dataset(fasta,'((a:0.1,b:0.2):0.15,c:0.25);'),{maxIterations:100,tolerance:1e-10});
    const vertex=fitJc69Branches(dataset(fasta,'(a:0.1,b:0.2,c:0.4);'),{maxIterations:100,tolerance:1e-10});
    expect(split.edges).toHaveLength(3);expect(vertex.edges).toHaveLength(3);
    expect(split.originalLogLikelihood!).toBeCloseTo(vertex.originalLogLikelihood!,11);
    expect(split.fittedLogLikelihood).toBeCloseTo(vertex.fittedLogLikelihood,9);
    for(const name of ['a','b','c']){
      const a=split.edges.find(edge=>edge.aLabel===name||edge.bLabel===name)!;
      const b=vertex.edges.find(edge=>edge.aLabel===name||edge.bLabel===name)!;
      expect(a.fittedLength).toBeCloseTo(b.fittedLength,6);
    }
  });

  test('states an iteration limit honestly and rejects unsupported settings/data before fitting',()=>{
    const input=dataset('>a\nAAAAAAAACCCC\n>b\nAAAAGGAACTCC\n>c\nAACAAAGGCCCT\n','(a:0.1,b:0.2,c:0.4);');
    expect(fitJc69Branches(input,{maxIterations:1,tolerance:1e-12}).stopReason).toBe('iteration-limit');
    expect(()=>resolveJc69BranchFitOptions(10,{substitution:{model:'HKY85'}})).toThrow('Unsupported');
    expect(()=>resolveJc69BranchFitOptions(10,{maxIterations:1.5})).toThrow('integer');
    expect(()=>fitJc69Branches(dataset('>a\nNN\n>b\n??\n'))).toThrow('No informative');
    const names=Array.from({length:33},(_,i)=>'t'+i);
    expect(()=>fitJc69Branches(dataset(names.map(id=>'>'+id+'\nA').join('\n'),'('+names.map(id=>id+':0.1').join(',')+');'))).toThrow('at most 32');
    const many=Array.from({length:16},(_,tip)=>Array.from({length:4096},(_,column)=>'ACGT'[(column>>(tip%6*2))&3]).join(''));
    expect(()=>fitJc69Branches(dataset(many.map((sequence,i)=>'>t'+i+'\n'+sequence).join('\n'),
      '('+many.map((_,i)=>'t'+i+':0.1').join(',')+');'),{maxIterations:200})).toThrow('work budget');
  });

  test('replays complete numerical evidence, exports every row, and rejects independently rehashed changes',async()=>{
    const fit=await createJc69BranchFitExperiment({kind:'ancestral',input:dataset()});
    const content=serializeAnalysisRecord(fit.record);
    expect(serializeAnalysisRecord((await replayJc69BranchFitExperiment(content)).record)).toBe(content);
    const tsv=exportJc69BranchFitTsv(fit);expect(tsv).toContain('fitted_length');expect(tsv).toContain(fit.record.resultId);
    expect(tsv).toContain('# section\tconvergence_trace');expect(tsv).toContain('# section\tpatterns');
    expect(tsv).toContain('# section\tsites');expect(tsv).toContain('\n8\t1\t\n');expect(tsv).toContain('# section\twarnings');
    const forged=await rehash(fit.record,draft=>{
      (draft.fields.branchFit.value as unknown as {edges:Array<{fittedLength:number}>}).edges[0].fittedLength+=.1;
    });
    await expect(replayJc69BranchFitExperiment(forged)).rejects.toThrow('Fresh JC69');
    const falseMetadata=await rehash(fit.record,draft=>{draft.method.implementation='Unverified alternate optimizer';});
    await expect(replayJc69BranchFitExperiment(falseMetadata)).rejects.toThrow('Fresh JC69');
    const ancestry=await createFittedAncestralExperiment(content);
    expect(ancestry.branchFitResultId).toBe(fit.record.resultId);
    expect(ancestry.record.method.id).toBe('jc69-fitted-ancestral');
    expect(ancestry.input.tree.newick).toBe(fit.result.fittedNewick);
    expect(ancestry.result.logLikelihood!).toBeCloseTo(fit.result.fittedLogLikelihood,11);
    const full=serializeAnalysisRecord(ancestry.record);
    expect(serializeAnalysisRecord((await replayFittedAncestralExperiment(full)).record)).toBe(full);
    const altered=await rehash(ancestry.record,draft=>{
      (draft.fields.lineage.value as Record<string,string>).branchFitResultId='0'.repeat(64);
    });
    await expect(replayFittedAncestralExperiment(altered)).rejects.toThrow('Fresh fitted ancestral');
    await expect(createFittedAncestralExperiment(content,{substitution:{model:'JC69',source:'explicit',siteRates:[{rate:1,weight:1}]}})).rejects.toThrow('same one-category');
  });

  test('freshly verifies the complete aligned/rooted/fit/reconstruction lineage and rejects parent replacement',async()=>{
    const original=await createAlignedPhylogenyExperiment({name:'Rooted lineage oracle',kind:'local',reference:'Explicit aligned fixture',
      fasta:'>a\nAAAAAAAA\n>b\nAAAAAAAA\n>c\nCCCCAAAA\n>d\nCCCCAAAA\n'},
      {distance:'jc69',bootstrap:0,seed:7,deletion:'complete',branchLengths:'nonnegative-least-squares'});
    expect(original.record).toBeDefined();
    const rooted=await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(original.record),
      {outgroup:['a','b'],fractionFromOutgroup:.3,evidence:'Independent supplied outgroup evidence',dateIndependent:true});
    const fit=await createJc69BranchFitExperiment({kind:'rooted-nj',content:serializeAnalysisRecord(rooted.record),license:'CC0'});
    expect(fit.rootedResultId).toBe(rooted.record.resultId);expect(fit.unrootedResultId).toBe(original.record.resultId);
    const result=await createFittedAncestralExperiment(serializeAnalysisRecord(fit.record));
    expect(result.rootedResultId).toBe(rooted.record.resultId);expect(result.branchFit.record.inputs[1].id).toBe('rootedPhylogeny');
    const fresh=await replayFittedAncestralExperiment(serializeAnalysisRecord(result.record));
    expect(fresh.record.resultId).toBe(result.record.resultId);
    const forged=await rehash(fit.record,draft=>{
      (draft.inputs[0].data as unknown as AncestralDataset).alignment.fasta='>a\nAAAA\n>b\nAAAA\n>c\nAAAA\n>d\nAAAA\n';
    });
    await expect(replayJc69BranchFitExperiment(forged)).rejects.toThrow('Fresh JC69');
  });

  test('produces and reciprocally replays exact complete records across genuine Bun and Node engines',async()=>{
    const entry=`import {createJc69BranchFitExperiment,createFittedAncestralExperiment,replayJc69BranchFitExperiment,replayFittedAncestralExperiment,exportJc69BranchFitTsv} from ${JSON.stringify(import.meta.dir+'/phylogeny-likelihood-fit.ts')};
      import {serializeAnalysisRecord} from ${JSON.stringify(import.meta.dir+'/../analysis-result.ts')};
      import {createAlignedPhylogenyExperiment} from ${JSON.stringify(import.meta.dir+'/aligned-phylogeny.ts')};
      import {rootAlignedPhylogenyExperiment} from ${JSON.stringify(import.meta.dir+'/phylogeny-rooting.ts')};
      const input=${JSON.stringify(dataset())};
      const sources=[{kind:'ancestral',input},
        {kind:'ancestral',input:{...input,tree:{...input.tree,newick:'((a:0,b:0.2):0.1,c:0.3);'},alignment:{...input.alignment,fasta:'>a\\nARACTA\\n>b\\nACAGTA\\n>c\\nGTAGAA\\n'}}}];
      const unrooted=await createAlignedPhylogenyExperiment({name:'portable rooted source',kind:'local',reference:'exact independent quartet',fasta:'>a\\nAAAAAAAA\\n>b\\nAAAAAAAA\\n>c\\nCCCCAAAA\\n>d\\nCCCCAAAA\\n'},{distance:'jc69',bootstrap:0,seed:7,branchLengths:'nonnegative-least-squares'});
      const root=await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(unrooted.record),{outgroup:['a','b'],fractionFromOutgroup:.25,evidence:'explicit hypothesis',dateIndependent:true});
      sources.push({kind:'rooted-nj',content:serializeAnalysisRecord(root.record),license:'CC0'});
      const outputs=[];
      for(const source of sources){const fit=await createJc69BranchFitExperiment(source);const content=serializeAnalysisRecord(fit.record);
        const ancestral=await createFittedAncestralExperiment(content);outputs.push({fit:content,ancestral:serializeAnalysisRecord(ancestral.record),tsv:exportJc69BranchFitTsv(fit)});}
      if(globalThis.__crossEngineRecords){for(const record of globalThis.__crossEngineRecords){
        const fit=await replayJc69BranchFitExperiment(record.fit);const ancestor=await replayFittedAncestralExperiment(record.ancestral);
        if(serializeAnalysisRecord(fit.record)!==record.fit||serializeAnalysisRecord(ancestor.record)!==record.ancestral||exportJc69BranchFitTsv(fit)!==record.tsv)throw new Error('Cross-engine output mismatch');}}
      process.stdout.write(JSON.stringify(outputs));`;
    const built=await Bun.build({entrypoints:['portable-jc69-fit-entry'],target:'node',format:'esm',plugins:[{
      name:'portable-jc69-fit-test',setup(build){build.onResolve({filter:/^portable-jc69-fit-entry$/},()=>({path:'entry',namespace:'portable-fit'}));
        build.onLoad({filter:/.*/,namespace:'portable-fit'},()=>({contents:entry,loader:'ts'}));},
    }]});
    expect(built.success).toBe(true);const code=await built.outputs[0].text();
    const run=(engine:'node'|'bun',records?:string)=>{
      const source=(records?'globalThis.__crossEngineRecords='+records+';\n':'')+code;
      const child=Bun.spawnSync(engine==='node'?['node','--input-type=module']:[process.execPath,'run','-'],{
        stdin:new TextEncoder().encode(source),stdout:'pipe',stderr:'pipe'});
      expect(new TextDecoder().decode(child.stderr)).toBe('');expect(child.exitCode).toBe(0);return new TextDecoder().decode(child.stdout);
    };
    const node=run('node'),bun=run('bun');expect(node).toBe(bun);
    expect(run('node',bun)).toBe(node);expect(run('bun',node)).toBe(bun);
  });
});
