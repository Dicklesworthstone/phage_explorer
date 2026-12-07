import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import snapshot from '../../../../data/protein-references/lambda-lamb-v1.json';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../../core/src/analysis-replay';
import { runTerminalResearchWorker } from '../../../../scripts/research-workflow';
import { prepareProteinCoordinateInput } from '../../../core/src/protein-reference';
import { executeProteinStructureJob, runProteinStructureJob, parseProteinStructureCommand, runProteinStructureCommand } from './protein-structure';

const reference=JSON.stringify(snapshot);

function comparisonCoordinates(id: string, shifted: boolean) {
  const points = shifted ? [[10,-5,7],[10,-2,7],[6,-5,7],[8,-3,17]] : [[0,0,0],[3,0,0],[0,4,0],[2,2,2]];
  const cif = 'data_' + id + '\nloop_\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
    'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z','occupancy','pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n' + points.map((point, i) => 'ATOM C CA . ALA A ' + (i + 1) + ' Z ' + (i - 2) + ' ? ' + point.join(' ') + ' 1 1').join('\n') + '\n#\n';
  return prepareProteinCoordinateInput(cif, '>' + id + '\nAAAA', id + '.cif', { labelAsymId: 'A', proteinStart: 1 });
}

describe('native protein superposition journey', () => {
  it('parses explicit source/row preparation and immutable fit settings without contact-option leakage', () => {
    const prepared = parseProteinStructureCommand(['prepare-comparison','ref.json','--mobile','mobile.json','--alignment','shared.faa',
      '--reference-row','reference','--mobile-row','mobile','--alignment-source','Supplied correspondence','--alignment-citation','Notebook 42'])!;
    assert.deepEqual(prepared.comparisonPreparation, { mobile: 'mobile.json', alignment: 'shared.faa', referenceProteinId: 'reference', mobileProteinId: 'mobile',
      source: { kind: 'local', description: 'Supplied correspondence', reference: 'Notebook 42' } });
    assert.deepEqual(parseProteinStructureCommand(['compare','input.json','--fit-columns','3,1,2','--format','residues'])!.comparisonOptions, { fitColumns: [3,1,2] });
    assert.deepEqual(parseProteinStructureCommand(['compare','input.json'])!.comparisonOptions, { fitColumns: null });
    for (const args of [
      ['compare','input.json','--fit-columns','1,1,2'], ['compare','input.json','--fit-columns','1,2.5,3'],
      ['compare','input.json','--surface'], ['compare','input.json','--format','contacts'], ['replay','saved.json','--fit-columns','1,2,3'],
      ['prepare-comparison','-','--mobile','-','--alignment','msa.faa','--reference-row','r','--mobile-row','m'],
      ['prepare-comparison','ref.json','--mobile','m.json','--alignment','msa.faa','--mobile-row','m'],
    ]) assert.throws(() => parseProteinStructureCommand(args));
  });

  it('prepares both original files, inspects, fits a subset, exports all displacements and replays through the actual native worker', async () => {
    const reference = comparisonCoordinates('reference', false), mobile = comparisonCoordinates('mobile', true);
    const prepared = await runProteinStructureJob({ operation: 'prepare-comparison', input: { name: 'reference.json', text: JSON.stringify(reference) },
      comparisonPreparation: { mobileText: JSON.stringify(mobile), alignmentText: '>reference\nAAAA\n>mobile\nAAAA', alignmentName: 'shared.faa',
        referenceProteinId: 'reference', mobileProteinId: 'mobile', source: { kind: 'local', description: 'Original alignment', reference: 'Notebook 42' } } });
    const input = JSON.parse(prepared.content); assert.deepEqual(input.reference, reference); assert.deepEqual(input.mobile, mobile);
    const inspected = await runProteinStructureJob({ operation: 'inspect', input: { name: 'comparison.json', text: prepared.content } });
    assert.equal(inspected.content, prepared.content);
    let stdout = '', stderr = '';
    const code = await runProteinStructureCommand(['compare','-','--fit-columns','1,2,3'], { stdin: Readable.from([prepared.content]),
      stdout: new Writable({ write(chunk,_encoding,done) { stdout += chunk.toString(); done(); } }),
      stderr: new Writable({ write(chunk,_encoding,done) { stderr += chunk.toString(); done(); } }) });
    assert.equal(code, 0, stderr);
    const record = await parseAnalysisRecord(stdout), result = record.fields.comparison.value as any;
    assert.equal(record.method.id, 'supplied-protein-rigid-superposition'); assert.deepEqual(record.parameters.fitColumns, [1,2,3]);
    assert.ok(result.fitRmsdAngstrom < 1e-12); assert.ok(Math.abs(result.matchedRmsdAngstrom - 4) < 1e-12);
    assert.ok(Math.abs(result.residues[3].displacementAngstrom - 8) < 1e-12);
    const replay = await runProteinStructureJob({ operation: 'replay', input: { name: 'saved.json', text: stdout } });
    assert.equal(replay.verified, true); assert.equal(replay.identity, record.resultId);
    assert.ok(replay.residues!.includes('displacement_angstrom')); assert.ok(replay.residues!.includes('Notebook 42'));
    assert.equal(replay.contacts, null);
    const forged = structuredClone(record); (forged.fields.comparison.value as any).matchedRmsdAngstrom = 0;
    await assert.rejects(runProteinStructureJob({ operation: 'replay', input: { name: 'forged.json', text: serializeAnalysisRecord(await createAnalysisRecord(forged)) } }), /Fresh|differ/);
    await assert.rejects(executeProteinStructureJob({ operation: 'compare', input: { name: 'comparison.json', text: prepared.content }, options: { contactCutoffAngstrom: 8 } }), /without contact/);
  }, 20000);
});

describe('protein-structure command contracts',()=>{
  it('parses settings and prevents changing replayed evidence',()=>{
    assert.equal(parseProteinStructureCommand([]),null);
    assert.equal(parseProteinStructureCommand(['--help']),null);
    assert.deepEqual(parseProteinStructureCommand(['analyze','ref.json','--protein','lambda-j','--chain','none','--scope','chain','--cutoff','7.5','--separation','5','--format','contacts','--output','-']),
      {operation:'analyze',input:'ref.json',output:undefined,format:'contacts',
        options:{proteinId:'lambda-j',chainLabelAsymId:null,contactScope:'chain',contactCutoffAngstrom:7.5,minSequenceSeparation:5}});
    assert.throws(()=>parseProteinStructureCommand(['replay','saved.json','--cutoff','10']));
    assert.throws(()=>parseProteinStructureCommand(['inspect','ref.json','--format','contacts']));
  });

  it('authors explicit surface settings without changing existing geometry defaults',()=>{
    assert.deepEqual(parseProteinStructureCommand(['analyze','coordinates.json'])!.options,{});
    assert.deepEqual(parseProteinStructureCommand(['analyze','coordinates.json','--surface'])!.options,
      {surface:{probeRadiusAngstrom:1.4,pointsPerAtom:960}});
    assert.deepEqual(parseProteinStructureCommand(['analyze','coordinates.json','--surface','--probe-radius','0',
      '--surface-points','3840','--scope','chain'])!.options,
      {contactScope:'chain',surface:{probeRadiusAngstrom:0,pointsPerAtom:3840}});
    assert.throws(()=>parseProteinStructureCommand(['analyze','coordinates.json','--format','surface']),/requires --surface/);
    for (const settings of [
      ['--probe-radius','1.4'],['--surface-points','960'],
      ['--surface','--probe-radius','NaN'],['--surface','--probe-radius','5.1'],
      ['--surface','--surface-points','59'],['--surface','--surface-points','9601'],
      ['--surface','--surface-points','120.5'],
    ]) assert.throws(()=>parseProteinStructureCommand(['analyze','coordinates.json',...settings]));
  });

  it('rejects surface settings during preparation, inspection and immutable replay',()=>{
    for (const operation of ['inspect','replay']) {
      assert.throws(()=>parseProteinStructureCommand([operation,'saved.json','--surface']),/settings/);
      assert.throws(()=>parseProteinStructureCommand([operation,'saved.json','--probe-radius','2']),/settings/);
    }
    assert.throws(()=>parseProteinStructureCommand(['prepare','private.cif','--sequence','protein.faa',
      '--chain','A','--protein-start','1','--surface']),/analysis settings/);
  });

  it('inspects the exact versioned source bundle without computing geometry',async()=>{
    const result=await executeProteinStructureJob({operation:'inspect',input:{name:'lambda.json',text:reference}});
    const parsed=JSON.parse(result.content);
    assert.equal(parsed.bundleSha256,snapshot.bundleSha256);
    assert.equal(parsed.proteins[0].accession,'P03749');
    assert.equal(result.identity,null);
    assert.equal(result.residues,null);
  });

  it('computes observed mapped geometry and verified replay with stable identity',async()=>{
    const first=await executeProteinStructureJob({operation:'analyze',input:{name:'lambda.json',text:reference},
      options:{contactScope:'assembly',contactCutoffAngstrom:8,minSequenceSeparation:3}});
    const record=await parseAnalysisRecord(first.content);
    assert.equal(record.method.id,'mapped-protein-reference-evidence');
    assert.equal(record.inputs[0].source,'external');
    const structure=record.fields.structure.value as any;
    assert.equal(structure.protein.accession,'P03749');
    assert.ok(structure.coverage.coordinateResidues>0);
    assert.ok(first.residues!.includes('protein_position_1based'));
    assert.ok(first.contacts!.includes('distance_angstrom'));
    const replay=await executeProteinStructureJob({operation:'replay',input:{name:'saved.json',text:first.content}});
    assert.equal(replay.verified,true);
    assert.equal(replay.identity,record.resultId);
    assert.equal((await parseAnalysisRecord(replay.content)).resultId,record.resultId);
  });

  it('supports alignment-only analysis without inventing unavailable coordinates',async()=>{
    const first=await executeProteinStructureJob({operation:'analyze',input:{name:'lambda.json',text:reference},
      options:{chainLabelAsymId:null}});
    const record=await parseAnalysisRecord(first.content);
    const structure=record.fields.structure.value as any;
    assert.equal(structure.chain,null);
    assert.equal(structure.coverage.coordinateResidues,0);
    assert.equal(structure.residues.every((row:any)=>row.coordinate===null),true);
  });
});


describe('native standalone mmCIF prepare/analyze/replay',()=>{
  const cif='data_literal\nloop_\n'+['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id','label_asym_id',
    'label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z','occupancy','pdbx_PDB_model_num']
    .map(name=>'_atom_site.'+name).join('\n')+'\nATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1\nATOM C CA . ASP A 3 Z 10 A 3 4 0 1 1\n#\n';
  it('requires explicit chain/polymer placement and refuses preparation overrides during replay',()=>{
    const command=parseProteinStructureCommand(['prepare','private.cif','--sequence','protein.faa','--chain','A','--protein-start','3','--source','Lab coordinates'])!;
    assert.deepEqual(command.preparation,{sequence:'protein.faa',labelAsymId:'A',proteinStart:3,model:1,alternateLocation:null,
      source:{kind:'local',description:'Lab coordinates',reference:null}});
    assert.throws(()=>parseProteinStructureCommand(['prepare','private.cif','--sequence','protein.faa','--chain','A']),/protein-start/);
    assert.throws(()=>parseProteinStructureCommand(['prepare','-','--sequence','-','--chain','A','--protein-start','1']),/stdin/);
    assert.throws(()=>parseProteinStructureCommand(['replay','saved.json','--model','2']),/only to prepare/);
  });

  it('accepts an optional separately attributed MSA only with its explicit target and a single stdin',()=>{
    const args=['prepare','private.cif','--sequence','protein.faa','--chain','A','--protein-start','3'];
    const parsed=parseProteinStructureCommand([...args,'--alignment','aligned.faa','--alignment-target','chosen',
      '--alignment-source','Own MSA','--alignment-citation','Notebook MSA','--alignment-demo'])!;
    assert.deepEqual(parsed.preparation!.alignment,{file:'aligned.faa',proteinId:'chosen',
      source:{kind:'demo',description:'Own MSA',reference:'Notebook MSA'}});
    assert.equal(parsed.preparation!.source.kind,'local');
    assert.throws(()=>parseProteinStructureCommand([...args,'--alignment','aligned.faa']),/alignment-target/);
    assert.throws(()=>parseProteinStructureCommand([...args,'--alignment-target','chosen']),/alignment/);
    assert.throws(()=>parseProteinStructureCommand([...args,'--alignment-source','Unattached']),/alignment/);
    assert.throws(()=>parseProteinStructureCommand(['prepare','-','--sequence','protein.faa','--chain','A','--protein-start','3',
      '--alignment','-','--alignment-target','chosen']),/stdin/);
    assert.throws(()=>parseProteinStructureCommand(['replay','saved.json','--alignment','new.faa','--alignment-target','chosen']),/only to prepare/);
  });

  it('prepares, analyzes and replays exact MSA targets alongside local coordinates',async()=>{
    const preparation={proteinFasta:'>target\nMKACDEFGH\n',labelAsymId:'A',proteinStart:3,model:1,alternateLocation:null,
      source:{kind:'local' as const,description:'Own coordinate source',reference:null},
      alignment:{name:'aligned.faa',fasta:'>chosen\n-MKACD-EFGH\n>other\nAMK-CDKEFGH\n',proteinId:'chosen',
        source:{kind:'local' as const,description:'Own alignment source',reference:'MSA notebook'}}};
    const prepared=await executeProteinStructureJob({operation:'prepare',input:{name:'private.cif',text:cif},preparation});
    const input=JSON.parse(prepared.content);
    assert.equal(input.alignment.proteinId,'chosen');
    assert.equal(input.alignment.input.source.reference,'MSA notebook');
    const result=await executeProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content}});
    const record=await parseAnalysisRecord(result.content),geometry=record.fields.geometry.value as any;
    assert.equal(record.method.version,'2');
    assert.equal(geometry.residues[2].alignment.entropyBits,null);
    assert.equal(geometry.residues[3].coordinate,null);
    assert.equal(geometry.residues[3].alignment.entropyBits,0);
    assert.ok(result.residues!.includes('alignment_column_1based'));
    const replay=await executeProteinStructureJob({operation:'replay',input:{name:'saved.json',text:result.content}});
    assert.equal(replay.verified,true);
    assert.equal(replay.content,result.content); assert.equal(replay.residues,result.residues);
    await assert.rejects(executeProteinStructureJob({operation:'prepare',input:{name:'private.cif',text:cif},
      preparation:{...preparation,alignment:{...preparation.alignment,proteinId:'other'}}}),/complete ungapped alignment target/);
  });

  it('accepts explicit partner mapping files only during preparation and enforces a single stdin',()=>{
    const args=['prepare','private.cif','--sequence','protein.faa','--chain','A','--protein-start','3'];
    assert.equal(parseProteinStructureCommand([...args,'--partners','partners.json'])!.preparation!.partners,'partners.json');
    assert.throws(()=>parseProteinStructureCommand(['replay','saved.json','--partners','partners.json']),/only to prepare/);
    assert.throws(()=>parseProteinStructureCommand(['analyze','input.json','--partners','partners.json']),/only to prepare/);
    assert.throws(()=>parseProteinStructureCommand(['prepare','-','--sequence','protein.faa','--chain','A','--protein-start','3',
      '--partners','-']),/stdin/);
  });

  it('prepares and freshly replays literal query-to-partner contacts through domain and generic native workers',async()=>{
    const complex=cif.replace('\n#\n','\nATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1\n#\n');
    const job={operation:'prepare' as const,input:{name:'complex.cif',text:complex},
      preparation:{proteinFasta:'>target\nMKACDEFGH\n',labelAsymId:'A',proteinStart:3,model:1,alternateLocation:null,
        source:{kind:'local' as const,description:'Literal 3-4-5 geometry',reference:'Coordinate notebook'},
        partners:[{protein:{id:'partner',description:'Own partner',sequence:'MGAT'},labelAsymId:'B',proteinStart:2,alternateLocation:null}]}};
    const prepared=await runProteinStructureJob(job);
    assert.equal(JSON.parse(prepared.content).partners[0].protein.sequence,'MGAT');
    const analyzed=await runProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content},
      options:{contactCutoffAngstrom:5,minSequenceSeparation:1}});
    const record=await parseAnalysisRecord(analyzed.content),geometry=record.fields.geometry.value as any;
    assert.equal(record.method.version,'3');
    assert.deepEqual(geometry.contacts.map((row:any)=>[row.kind,row.query.proteinPosition,row.partner.proteinPosition,row.distanceAngstrom]),
      [['intrachain',3,5,5],['interchain',3,2,4]]);
    assert.equal(geometry.partners[0].unmappedResidues,3);
    assert.ok(analyzed.contacts!.includes('interchain\ttarget\tA\tZ\t3\t1\t-2\t\tA\tpartner\tB\tY\t2\t1\t-8\tA\tG\t4'));
    const replay=await runProteinStructureJob({operation:'replay',input:{name:'saved.json',text:analyzed.content}});
    assert.equal(replay.verified,true);assert.equal(replay.content,analyzed.content);assert.equal(replay.contacts,analyzed.contacts);
    // The shared/browser dispatcher and the generic native worker must both
    // delegate v3 validation to the domain producer without a version whitelist.
    const submitted='\uFEFF\n'+analyzed.content+'\n';
    const inputSha256=createHash('sha256').update(submitted,'utf8').digest('hex');
    const shared=await replayAnalysisRecord(submitted,'json');
    assert.equal(shared.record.method.version,'3');
    assert.equal(shared.exportText,analyzed.content);
    assert.equal(shared.inputSha256,inputSha256);
    assert.deepEqual(shared.formats,['json','tsv']);
    const generic=await runTerminalResearchWorker({type:'replay-experiment',content:submitted,outputFormat:'tsv'},
      AbortSignal.timeout(15000));
    if(generic.type!=='experiment-replayed') throw new Error('Expected a generic native experiment replay.');
    assert.equal(generic.report.verified,true);
    assert.equal(generic.report.method.version,'3');
    assert.equal(generic.report.resultId,record.resultId);
    assert.equal(generic.report.inputRecordSha256,inputSha256);
    assert.equal(generic.exportText,analyzed.residues);
    assert.ok(generic.exportText!.includes('interchain_neighbors'));
    const forged=structuredClone(record);
    (forged.fields.geometry.value as any).contacts[1].distanceAngstrom=2;
    const rehashed=serializeAnalysisRecord(await createAnalysisRecord(forged));
    await assert.rejects(runTerminalResearchWorker({type:'replay-experiment',content:rehashed,outputFormat:'json'},
      AbortSignal.timeout(15000)),/differ|recomput/i);
    const invalid=structuredClone(job);invalid.preparation.partners[0].labelAsymId='missing';
    await assert.rejects(executeProteinStructureJob(invalid),/Partner chain missing/);
  },30000);

  it('prepares ordinary input, computes literal geometry and verifies a fresh native replay',async()=>{
    const prepared=await executeProteinStructureJob({operation:'prepare',input:{name:'private.cif',text:cif},
      preparation:{proteinFasta:'>target\nMKACDEFGH\n',labelAsymId:'A',proteinStart:3,model:1,alternateLocation:null,
        source:{kind:'local',description:'Independent 3-4-5 coordinate control',reference:null}}});
    assert.equal(JSON.parse(prepared.content).format,'phage-explorer-protein-coordinates');
    assert.equal(prepared.identity,null);
    const inspected=await executeProteinStructureJob({operation:'inspect',input:{name:'input.json',text:prepared.content}});
    assert.equal(inspected.content,prepared.content);
    const result=await executeProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content},
      options:{contactCutoffAngstrom:5,minSequenceSeparation:1}});
    const record=await parseAnalysisRecord(result.content),geometry=record.fields.geometry.value as any;
    assert.equal(record.method.id,'supplied-mmcif-protein-geometry');
    assert.deepEqual(geometry.contacts.map((row:any)=>[row.query.proteinPosition,row.partner.proteinPosition,row.distanceAngstrom]),[[3,5,5]]);
    assert.equal(geometry.coverage.unmappedResidues,7);
    assert.ok(result.contacts!.includes('target\tA\tZ\t3\t1\t-2'));
    const replay=await executeProteinStructureJob({operation:'replay',input:{name:'saved.json',text:result.content}});
    assert.equal(replay.verified,true);
    assert.equal(replay.content,result.content);
    assert.equal(replay.contacts,result.contacts);
    await assert.rejects(executeProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content},options:{contactScope:'assembly'}}),/assembly/);
  });

  it('prepares, measures and replays heavy-atom surface evidence through native and shared workers',async()=>{
    const spheres=cif.slice(0,cif.indexOf('ATOM'))+
      'ATOM C CA . GLY A 1 Z -2 ? 0 0 0 1 1\nATOM O O . GLY A 1 Z -2 ? 20 0 0 1 1\n'+
      'ATOM C CA . GLY B 1 Y 7 A 0 0 4 1 1\n#\n';
    const prepared=await runProteinStructureJob({operation:'prepare',input:{name:'spheres.cif',text:spheres},
      preparation:{proteinFasta:'>query\nGG\n',labelAsymId:'A',proteinStart:1,model:1,alternateLocation:null,
        source:{kind:'demo',description:'Analytic intersecting spheres and isolated oxygen',reference:null},
        partners:[{protein:{id:'partner',description:'Sphere partner',sequence:'G'},labelAsymId:'B',proteinStart:1,alternateLocation:null}]}});
    const command=parseProteinStructureCommand(['analyze','input.json','--surface','--format','surface'])!;
    assert.equal(command.format,'surface');
    const analyzed=await runProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content},options:command.options});
    const record=await parseAnalysisRecord(analyzed.content),surface=(record.fields.geometry.value as any).surface;
    assert.equal(record.method.version,'4'); assert.equal(surface.coverage.heavyAtoms,3);
    assert.equal(surface.coverage.missingResidues,1); assert.equal(surface.coverage.incompleteResidues,2);
    assert.ok(Math.abs(surface.queryIsolatedSasaAngstrom2-4*Math.PI*(3.1**2+2.92**2))<1e-10);
    assert.ok(Math.abs(surface.totalBuriedSasaAngstrom2-4*Math.PI*3.1*(3.1-2))<0.5);
    assert.equal(surface.interfaceAreaAngstrom2,surface.totalBuriedSasaAngstrom2/2);
    assert.ok(analyzed.surface?.includes('partner'));
    const replay=await runProteinStructureJob({operation:'replay',input:{name:'surface.json',text:analyzed.content}});
    assert.equal(replay.verified,true); assert.equal(replay.content,analyzed.content); assert.equal(replay.surface,analyzed.surface);
    let stdout='',stderr='';
    const exit=await runProteinStructureCommand(['replay','-','--format','surface'],{
      stdin:Readable.from([analyzed.content]),
      stdout:new Writable({write(chunk,_encoding,done){stdout+=chunk.toString();done();}}),
      stderr:new Writable({write(chunk,_encoding,done){stderr+=chunk.toString();done();}}),
    });
    assert.equal(exit,0,stderr); assert.equal(stdout,analyzed.surface);
    const generic=await runTerminalResearchWorker({type:'replay-experiment',content:analyzed.content,outputFormat:'json'},
      AbortSignal.timeout(15000));
    if(generic.type!=='experiment-replayed') throw new Error('Expected shared surface replay.');
    assert.equal(generic.report.method.version,'4'); assert.equal(generic.exportText,analyzed.content);
    const forged=structuredClone(record);
    (forged.fields.geometry.value as any).surface.totalBuriedSasaAngstrom2+=1;
    await assert.rejects(runTerminalResearchWorker({type:'replay-experiment',
      content:serializeAnalysisRecord(await createAnalysisRecord(forged)),outputFormat:'json'},AbortSignal.timeout(15000)),/differ|recomput/i);
  },30000);

  it('prepares explicit side-chain-only conformers for surface analysis without changing legacy CA output',async()=>{
    const alternates=cif.slice(0,cif.indexOf('ATOM'))+
      'ATOM N N . ALA A 1 Z -2 ? -1 0 0 1 1\nATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1\n'+
      'ATOM C C . ALA A 1 Z -2 ? 1 0 0 1 1\nATOM O O . ALA A 1 Z -2 ? 1 1 0 1 1\n'+
      'ATOM C CB A ALA A 1 Z -2 ? 0 1 0 0.5 1\nATOM C CB B ALA A 1 Z -2 ? 0 -1 0 0.5 1\n#\n';
    const preparation={proteinFasta:'>query\nA\n',labelAsymId:'A',proteinStart:1,model:1,alternateLocation:'A',
      source:{kind:'demo' as const,description:'Shared backbone and selected side-chain conformer',reference:null}};
    const prepared=await runProteinStructureJob({operation:'prepare',input:{name:'alternates.cif',text:alternates},preparation});
    assert.equal(JSON.parse(prepared.content).structure.alternateLocation,'A');
    assert.equal(JSON.parse(prepared.content).structure.content,alternates);
    const legacy=await runProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content}});
    const legacyRecord=await parseAnalysisRecord(legacy.content);
    assert.equal(legacyRecord.method.version,'1'); assert.equal((legacyRecord.fields.geometry.value as any).surface,undefined);
    const surfaced=await runProteinStructureJob({operation:'analyze',input:{name:'input.json',text:prepared.content},options:{surface:{}}});
    const record=await parseAnalysisRecord(surfaced.content),geometry=record.fields.geometry.value as any;
    assert.equal(record.method.version,'4');
    assert.equal(geometry.surface.coverage.heavyAtoms,5); assert.equal(geometry.surface.coverage.completeResidues,1);
    assert.equal(geometry.surface.coverage.omittedAlternateAtoms,1); assert.equal(geometry.structure.omittedAlternateAtoms,0);
    const replay=await runProteinStructureJob({operation:'replay',input:{name:'saved.json',text:surfaced.content}});
    assert.equal(replay.content,surfaced.content); assert.equal(replay.surface,surfaced.surface);
    await assert.rejects(runProteinStructureJob({operation:'prepare',input:{name:'alternates.cif',text:alternates},
      preparation:{...preparation,alternateLocation:'C'}}),/alternate|conformer/i);
  },30000);
});
