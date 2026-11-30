import { describe, expect, test } from 'bun:test';
import { analyzeHostAnnotationScenario, createHostAnnotationRecord, mapHostAnnotations, replayHostAnnotationRecord,
  resolveHostAnnotationOptions, validateHostAnnotationInput, type HostAnnotationInput } from './host-annotation-mapping';
import { analysisJson, serializeAnalysisRecord } from '../analysis-result';
import type { HostModelInput } from './host-metabolism';

// Independent conservation: EX = R = BIO, so R's explicit upper bound controls the optimum.
export function annotationHostFixture(): HostModelInput {
  return { format: 'phage-explorer-host-model', version: 1,
    source: { kind: 'demo', name: 'Annotation algebra control', version: '1', organism: 'Synthetic', strain: 'Synthetic',
      accession: 'algebra', reference: 'Conservation of a and b', license: 'CC0', fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
    medium: { name: 'Ten units', reference: 'Explicit source bounds', bounds: [] },
    cobra: { id: 'single-route', metabolites: [{ id: 'a', compartment: 'c' }, { id: 'b', compartment: 'c' }], reactions: [
      { id: 'EX', metabolites: { a: 1 }, lower_bound: 0, upper_bound: 10 },
      { id: 'R', metabolites: { a: -1, b: 1 }, lower_bound: 0, upper_bound: 2, annotation: { 'ec-code': ['1.1.1.1'] } },
      { id: 'BIO', metabolites: { b: -1 }, lower_bound: 0, upper_bound: 100, objective_coefficient: 1 },
    ] } };
}
export function annotationGenomeFixture(qualifiers = ['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/translation="MK"'], location = '1..9'): HostAnnotationInput {
  return { format: 'phage-explorer-host-annotations', version: 1, source: { reference: 'Private synthetic annotation fixture', license: 'CC0' },
    genbank: { name: 'private.gb', text: ['LOCUS       VIRUS 9 bp DNA linear', 'VERSION     VIRUS.1',
      'FEATURES             Location/Qualifiers', '     CDS             ' + location, ...qualifiers.map(value => ' '.repeat(21) + value),
      'ORIGIN', '        1 atgaaataa', '//', ''].join('\n') } };
}
const raw = (input: HostModelInput) => input.cobra as { reactions: Array<Record<string, any>> };
const choice = (id: string, reactionId = 'R') => ({ mappingId: id, reactionId, lowerBound: 0, upperBound: 5, assumption: 'Hypothetical capacity five; annotation supplies no kinetics.' });

describe('source-bound host annotation candidates', () => {
  test('matches exact complete ECs, preserves repeated values/flags, and excludes gene-only features', async () => {
    const annotations = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/EC_number="1.1.1.1"', '/note="one"', '/note="two"', '/environmental_sample']);
    annotations.genbank.text = annotations.genbank.text.replace('     CDS', '     gene            1..9\n                     /EC_number="1.1.1.1"\n     CDS');
    const sourceBefore = JSON.stringify(annotations), model = annotationHostFixture(), modelBefore = JSON.stringify(model);
    const report = await mapHostAnnotations(model, annotations);
    expect(report.rows).toHaveLength(1); expect(report.rows[0].status).toBe('candidate');
    expect(report.rows[0].candidates).toEqual([{ reactionId: 'R', name: 'R', ecNumbers: ['1.1.1.1'] }]);
    expect(report.rows[0].features[0].qualifiers).toEqual({ locus_tag: 'v1', EC_number: ['1.1.1.1', '1.1.1.1'], note: ['one', 'two'], environmental_sample: '' });
    expect(report.rows[0].id).toMatch(/^[a-f0-9]{64}:[a-f0-9]{64}:cds:2$/);
    expect(report.genomes[0].contentId).toBe(report.rows[0].contentId);
    expect(report.genomes[0].sequenceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(report.model).toMatchObject({ id: 'single-route', accession: 'algebra', version: '1', annotatedReactions: 1, totalReactions: 3 });
    expect(report.model.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(annotations)).toBe(sourceBefore); expect(JSON.stringify(model)).toBe(modelBefore);
  });
  test('keeps incomplete, multi-activity, partial and unsupported CDS evidence unresolved', async () => {
    const cases = [
      annotationGenomeFixture(['/locus_tag="v1"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.-"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.n1"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/EC_number="1.1.1.-"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/EC_number="2.1.1.1"']),
      annotationGenomeFixture(undefined, '<1..9'), annotationGenomeFixture(undefined, 'REMOTE:1..9'),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/transl_table=99']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/translation="XX"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/translation="MK"', '/translation="XX"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/pseudo']),
      annotationGenomeFixture(['/locus_tag="v1"', '/locus_tag="v2"', '/EC_number="1.1.1.1"']),
      annotationGenomeFixture(['/EC_number="1.1.1.1"', '/gene="not-a-locus-tag"']),
      annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/protein_id="P1"', '/protein_id="P2"']),
    ];
    for (const annotations of cases) {
      const report = await mapHostAnnotations(annotationHostFixture(), annotations);
      expect(report.rows).toHaveLength(1); expect(report.rows[0].status).not.toBe('candidate'); expect(report.rows[0].reasons.length).toBeGreaterThan(0);
      await expect(analyzeHostAnnotationScenario(annotationHostFixture(), annotations, { choices: [choice(report.rows[0].id)] })).rejects.toThrow(/ambiguous or unresolved/);
    }
  });
  test('never picks one of several compartments or uses product names or alternative annotation namespaces', async () => {
    const model = annotationHostFixture(); raw(model).reactions.push({ ...raw(model).reactions[1], id: 'R_other' });
    const report = await mapHostAnnotations(model, annotationGenomeFixture());
    expect(report.rows[0].status).toBe('ambiguous'); expect(report.rows[0].candidates.map(row => row.reactionId)).toEqual(['R', 'R_other']);
    for (const annotation of [{ ec: '1.1.1.1' }, { 'ec-code': '1.1.1.-' }, { 'ec-code': ['1.1.1.n1'] }, {}]) {
      const other = annotationHostFixture(); raw(other).reactions[1].annotation = annotation;
      raw(other).reactions[1].name = 'Enzyme 1.1.1.1';
      const missing = await mapHostAnnotations(other, annotationGenomeFixture());
      expect(missing.rows[0].status).toBe('unresolved'); expect(missing.rows[0].candidates).toEqual([]);
    }
  });
  test('uses validated reaction IDs consistently while retaining the unchanged raw COBRA annotations', async () => {
    const model = annotationHostFixture(); raw(model).reactions[1].id = ' R ';
    const annotations = annotationGenomeFixture(), report = await mapHostAnnotations(model, annotations);
    expect(report.rows[0].status).toBe('candidate'); expect(report.rows[0].candidates[0].reactionId).toBe('R');
    const result = await analyzeHostAnnotationScenario(model, annotations, { choices: [choice(report.rows[0].id)] });
    expect(result.flux.perturbed!.objective).toBe(5);
    const saved = await createHostAnnotationRecord(model, annotations, result);
    expect(((saved.inputs[0].data as unknown as HostModelInput).cobra as { reactions: Array<{ id: string }> }).reactions[1].id).toBe(' R ');
    expect((await replayHostAnnotationRecord(serializeAnalysisRecord(saved))).record.resultId).toBe(saved.resultId);
  });
  test('requires complete initiation and termination in the annotated code, including reassigned stops', async () => {
    for (const [sequence, table] of [['CCGAAACCC', 1], ['ATGAAACCC', 1], ['CCGAAATAA', 1], ['ATGAAATGA', 4], ['ATGAAATAG', 15], ['ATGAAATGA', 25]] as const) {
      const annotations = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/transl_table=' + table]);
      annotations.genbank.text = annotations.genbank.text.replace('atgaaataa', sequence.toLowerCase());
      const report = await mapHostAnnotations(annotationHostFixture(), annotations);
      expect(report.rows[0].status).toBe('unresolved');
      expect(report.rows[0].reasons.some(reason => reason.includes('initiation codon') || reason.includes('terminal stop'))).toBe(true);
      await expect(analyzeHostAnnotationScenario(annotationHostFixture(), annotations, { choices: [choice(report.rows[0].id)] })).rejects.toThrow(/unresolved/);
    }
    const alternative = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/transl_table=11', '/translation="MK"']);
    alternative.genbank.text = alternative.genbank.text.replace('atgaaataa', 'gtgaaataa');
    expect((await mapHostAnnotations(annotationHostFixture(), alternative)).rows[0].status).toBe('candidate');
    const table4 = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/transl_table=4']);
    expect((await mapHostAnnotations(annotationHostFixture(), table4)).rows[0].status).toBe('candidate');
  });
  test('collapses contiguous join spellings on either strand and retains conflicting partial/EC evidence', async () => {
    for (const reverse of [false, true]) {
      const annotations = annotationGenomeFixture(undefined, reverse ? 'complement(1..9)' : '1..9');
      if (reverse) annotations.genbank.text = annotations.genbank.text.replace('atgaaataa', 'ttatttcat');
      const block = annotations.genbank.text.match(/     CDS[\s\S]*?(?=ORIGIN)/)![0];
      const joined = block.replace(reverse ? 'complement(1..9)' : '1..9', reverse ? 'complement(join(1..3,4..9))' : 'join(1..3,4..9)');
      annotations.genbank.text = annotations.genbank.text.replace('ORIGIN', joined + 'ORIGIN');
      const report = await mapHostAnnotations(annotationHostFixture(), annotations);
      expect(report.rows).toHaveLength(1); expect(report.duplicateCds).toBe(1); expect(report.rows[0].status).toBe('candidate');
      expect(report.rows[0].features).toHaveLength(2); expect(report.rows[0].features[1].location).toContain('join(');
    }
    for (const alternate of ['join(1..3,4..9)', '<1..9', 'join(1..3,<4..9)']) {
      const annotations = annotationGenomeFixture(), model = annotationHostFixture();
      raw(model).reactions.push({ ...raw(model).reactions[1], id: 'R2', annotation: { 'ec-code': '2.1.1.1' } });
      const block = annotations.genbank.text.match(/     CDS[\s\S]*?(?=ORIGIN)/)![0];
      const duplicate = block.replace('1..9', alternate).replace('1.1.1.1', alternate.includes('<') ? '1.1.1.1' : '2.1.1.1');
      annotations.genbank.text = annotations.genbank.text.replace('ORIGIN', duplicate + 'ORIGIN');
      const report = await mapHostAnnotations(model, annotations);
      expect(report.rows).toHaveLength(1); expect(report.rows[0].status).toBe('ambiguous'); expect(report.rows[0].features).toHaveLength(2);
      await expect(analyzeHostAnnotationScenario(model, annotations, { choices: [choice(report.rows[0].id)] })).rejects.toThrow(/ambiguous/);
    }
  });
  test('deduplicates coding locations, retains all duplicate qualifiers, and refuses conflicts', async () => {
    const annotations = annotationGenomeFixture(); const block = annotations.genbank.text.match(/     CDS[\s\S]*?(?=ORIGIN)/)![0];
    annotations.genbank.text = annotations.genbank.text.replace('ORIGIN', block + 'ORIGIN');
    let report = await mapHostAnnotations(annotationHostFixture(), annotations);
    expect(report.rows).toHaveLength(1); expect(report.duplicateCds).toBe(1); expect(report.rows[0].features).toHaveLength(2); expect(report.rows[0].status).toBe('candidate');
    annotations.genbank.text = annotations.genbank.text.replace('ORIGIN', block.replace('1.1.1.1', '2.1.1.1') + 'ORIGIN');
    report = await mapHostAnnotations(annotationHostFixture(), annotations);
    expect(report.rows[0].status).toBe('ambiguous'); expect(report.rows[0].ecNumbers).toEqual(['1.1.1.1', '2.1.1.1']);
    expect(report.rows[0].features).toHaveLength(3); expect(report.duplicateCds).toBe(2);
  });
  test('separates identical accession labels by exact imported content and deduplicates repeated records', async () => {
    const annotations = annotationGenomeFixture(); const original = annotations.genbank.text;
    annotations.genbank.text += original + original.replace('v1', 'v2');
    const report = await mapHostAnnotations(annotationHostFixture(), annotations);
    expect(report.duplicateRecords).toBe(1); expect(report.genomes).toHaveLength(2); expect(report.rows).toHaveLength(2);
    expect(report.rows[0].accession).toBe(report.rows[1].accession); expect(report.rows[0].id).not.toBe(report.rows[1].id);
  });
  test('handles large disjoint EC collections without expanding unmatched candidate lists', async () => {
    const model = annotationHostFixture(), route = raw(model).reactions[1];
    for (let i = 0; i < 177; i++) raw(model).reactions.push({ ...route, id: 'D' + i });
    const modelEcs = Array.from({ length: 600 }, (_, index) => '1.1.1.' + (100000 + index));
    for (const reaction of raw(model).reactions) reaction.annotation = { 'ec-code': modelEcs };
    const geneEcs = Array.from({ length: 600 }, (_, index) => '2.1.1.' + (100000 + index));
    const annotations = annotationGenomeFixture(['/locus_tag="disjoint"', ...geneEcs.map(ec => '/EC_number="' + ec + '"')]);
    expect(new TextEncoder().encode(JSON.stringify(model)).length).toBeLessThan(2 * 1024 * 1024);
    const report = await mapHostAnnotations(model, annotations);
    expect(report.model.annotatedReactions).toBe(180); expect(report.rows).toHaveLength(1);
    expect(report.rows[0].ecNumbers).toEqual(geneEcs); expect(report.rows[0].candidates).toEqual([]);
    expect(report.rows[0].status).toBe('ambiguous');
    expect(report.rows[0].reasons).toContain('No exact complete EC match in the supplied model annotation["ec-code"] values.');
    expect(report.rows[0].features[0].qualifiers).toEqual({ locus_tag: 'disjoint', EC_number: geneEcs });
  });
  test('bounds shared-EC candidate expansion before materializing a large Cartesian report', async () => {
    const model = annotationHostFixture(), route = raw(model).reactions[1];
    for (let i = 0; i < 97; i++) raw(model).reactions.push({ ...route, id: 'R' + i });
    const makeAnnotations = (count: number) => {
      const features = Array.from({ length: count }, (_, index) => '     CDS             ' + (index * 9 + 1) + '..' + (index * 9 + 9)
        + '\n                     /locus_tag="g' + index + '"\n                     /EC_number="1.1.1.1"').join('\n');
      const input = annotationGenomeFixture();
      input.genbank.text = 'LOCUS       SHARED ' + count * 9 + ' bp DNA linear\nVERSION     SHARED.1\nFEATURES             Location/Qualifiers\n'
        + features + '\nORIGIN\n        1 ' + 'atgaaataa'.repeat(count) + '\n//\n';
      return input;
    };
    const accepted = await mapHostAnnotations(model, makeAnnotations(1));
    expect(accepted.rows[0].candidates).toHaveLength(98); expect(accepted.rows[0].status).toBe('ambiguous');
    await expect(mapHostAnnotations(model, makeAnnotations(103))).rejects.toThrow(/candidate expansion/);
    // A small number of links with long legal reaction labels must hit the byte
    // budget too, before a many-CDS x many-name allocation can grow unbounded.
    for (const reaction of raw(model).reactions) reaction.name = '長'.repeat(1900);
    await expect(mapHostAnnotations(model, makeAnnotations(3))).rejects.toThrow(/candidate expansion/);
  });
  test('bounds retained annotation/report encoding and never silently drops long source evidence', async () => {
    const annotations = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/note="' + 'x'.repeat(1800000) + '"']);
    const source = annotations.genbank.text;
    // Duplicate source annotations would inflate the report even without a
    // shared EC; the JSON source input budget rejects expansion before import.
    await expect(mapHostAnnotations(annotationHostFixture(), { ...annotations, genbank: { ...annotations.genbank, text: source + source } })).rejects.toThrow(/2 MiB/);
    const escaped = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="1.1.1.1"', '/note="' + '\\'.repeat(1100000) + '"']);
    expect(new TextEncoder().encode(escaped.genbank.text).length).toBeLessThan(2 * 1024 * 1024);
    expect(() => validateHostAnnotationInput(escaped)).toThrow(/after JSON encoding/);
    // Invalid EC values are preserved both in original qualifier evidence and
    // the unresolved-value report; that duplication must respect the row cap.
    const hugeEc = annotationGenomeFixture(['/locus_tag="v1"', '/EC_number="' + 'x'.repeat(1600000) + '"']);
    await expect(mapHostAnnotations(annotationHostFixture(), hugeEc)).rejects.toThrow(/report exceeds 3 MiB/);
  });
  test('provides explicit zero coverage and enforces bounded original source input', async () => {
    const annotations = annotationGenomeFixture(); annotations.genbank.text = annotations.genbank.text.replace(/FEATURES[\s\S]*?(?=ORIGIN)/, '');
    expect((await mapHostAnnotations(annotationHostFixture(), annotations)).rows).toEqual([]);
    expect(() => validateHostAnnotationInput({ ...annotations, genbank: { name: 'x.fa', text: '>x\nATG' } })).toThrow(/original GenBank/);
    expect(() => validateHostAnnotationInput({ ...annotations, source: { reference: 'x', license: '' } })).toThrow(/license/);
    expect(() => validateHostAnnotationInput({ ...annotations, genbank: { name: 'x', text: 'x'.repeat(2 * 1024 * 1024 + 1) } })).toThrow(/2 MiB/);
    await expect(mapHostAnnotations(annotationHostFixture(), { ...annotations, genbank: { ...annotations.genbank, text: annotations.genbank.text.repeat(25) } })).rejects.toThrow(/1–24/);
  });
});

describe('annotation-backed conditional scenario and replay', () => {
  test('applies deliberate bounds to the existing solver and replays original annotations and hypotheses', async () => {
    const input = annotationHostFixture(), annotations = annotationGenomeFixture();
    annotations.genbank.text = annotations.genbank.text.replaceAll('\n', '\r\n');
    const report = await mapHostAnnotations(input, annotations);
    const options = { choices: [choice(report.rows[0].id)], variability: ['R'], parsimonious: true };
    const result = await analyzeHostAnnotationScenario(input, annotations, options);
    expect(result.flux.baseline.objective).toBe(2); expect(result.flux.perturbed!.objective).toBe(5); expect(result.flux.objectiveDelta).toBe(3);
    expect(result.flux.perturbed!.fluxes.R).toBe(5); expect(result.flux.perturbed!.certificate!.maxBalanceResidual).toBeLessThan(1e-7);
    expect(result.flux.perturbed!.parsimonious!.status).toBe('optimal');
    expect(result.flux.options.changes[0].evidence.gene).toEqual({ accession: 'VIRUS.1', locusTag: 'v1' });
    expect(result.flux.options.changes[0].evidence.description).toContain('assumed capacity:');
    const record = await createHostAnnotationRecord(input, annotations, result), content = serializeAnalysisRecord(record);
    expect(record.inputs[1].data).toEqual(analysisJson(annotations)); expect(record.method.id).toBe('host-annotation-flux');
    const replay = await replayHostAnnotationRecord(content);
    expect(replay.record.resultId).toBe(record.resultId); expect(replay.result).toEqual(result); expect(replay.annotations.genbank.text).toBe(annotations.genbank.text);
  });
  test('does not silently transfer choices to a changed genome or newly ambiguous model', async () => {
    const input = annotationHostFixture(), annotations = annotationGenomeFixture();
    const report = await mapHostAnnotations(input, annotations), options = { choices: [choice(report.rows[0].id)] };
    const changed = annotationGenomeFixture(); changed.genbank.text = changed.genbank.text.replace('v1', 'v2');
    await expect(analyzeHostAnnotationScenario(input, changed, options)).rejects.toThrow(/Selected mapping/);
    const editedModel = annotationHostFixture(); raw(editedModel).reactions[1].upper_bound = 4;
    await expect(analyzeHostAnnotationScenario(editedModel, annotations, options)).rejects.toThrow(/Selected mapping/);
    raw(input).reactions.push({ ...raw(input).reactions[1], id: 'R2' });
    await expect(analyzeHostAnnotationScenario(input, annotations, options)).rejects.toThrow(/Selected mapping/);
    await expect(analyzeHostAnnotationScenario(annotationHostFixture(), annotations, { choices: [choice(report.rows[0].id, 'BIO')] })).rejects.toThrow(/Selected mapping/);
  });
  test('rejects duplicate assignments, unknown settings and missing explicit capacity hypotheses', () => {
    expect(() => resolveHostAnnotationOptions({ choices: [choice('a'), choice('b')] })).toThrow(/at most once/);
    expect(() => resolveHostAnnotationOptions({ choices: [choice('a'), choice('a', 'EX')] })).toThrow(/at most once/);
    expect(() => resolveHostAnnotationOptions({ choices: [{ ...choice('a'), assumption: '' }] })).toThrow(/hypothesis/);
    expect(() => resolveHostAnnotationOptions({ choices: [{ ...choice('a'), upperBound: NaN }] })).toThrow(/finite/);
    expect(() => resolveHostAnnotationOptions({ choices: [{ ...choice('a'), lowerBound: 6 }] })).toThrow(/exceeds/);
    expect(() => resolveHostAnnotationOptions({ automaticCapacity: true })).toThrow(/Unsupported/);
    expect(() => resolveHostAnnotationOptions({ choices: 'R' })).toThrow(/at most 50/);
  });
  test('recomputes mappings and flux rather than trusting even self-consistently signed false outputs', async () => {
    const input = annotationHostFixture(), annotations = annotationGenomeFixture(), report = await mapHostAnnotations(input, annotations);
    const result = await analyzeHostAnnotationScenario(input, annotations, { choices: [choice(report.rows[0].id)] });
    result.flux.perturbed!.objective = 99;
    const signed = await createHostAnnotationRecord(input, annotations, result);
    await expect(replayHostAnnotationRecord(serializeAnalysisRecord(signed))).rejects.toThrow(/Fresh annotation mappings/);
    const clean = await analyzeHostAnnotationScenario(input, annotations, { choices: [choice(report.rows[0].id)] });
    clean.report.rows[0].features[0].qualifiers = { EC_number: '9.9.9.9' };
    await expect(replayHostAnnotationRecord(serializeAnalysisRecord(await createHostAnnotationRecord(input, annotations, clean)))).rejects.toThrow(/Fresh annotation mappings/);
  });
});
