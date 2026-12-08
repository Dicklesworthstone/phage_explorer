import { describe, expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { bindingExp, bindingLog } from './binding-arithmetic';
import { createBindingRecord, createBindingTemplate, exportBindingTsv, replayBindingRecord, bindingMethod,
  type BindingInput } from './equilibrium-binding';
import { serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

describe('versioned deterministic binding arithmetic', () => {
  it('matches independent high-precision logarithm and exponential constants across the bounded domain', () => {
    // Reference values from high-precision elementary-series/Decimal arithmetic,
    // independent of the deterministic production implementations.
    const logarithms = [[1e-12, -27.631021115928548], [.5, -.6931471805599453],
      [1, 0], [2, .6931471805599453], [10, 2.302585092994046], [1e12, 27.631021115928548]];
    for (const [input, expected] of logarithms) expect(Math.abs(bindingLog(input) - expected)).toBeLessThan(8e-15);
    const exponentials = [[-28, 6.914400106940203e-13], [-1, .36787944117144233], [0, 1],
      [1, 2.718281828459045], [28, 1446257064291.475]];
    for (const [input, expected] of exponentials) expect(Math.abs(bindingExp(input) / expected - 1)).toBeLessThan(1e-15);
    expect(bindingLog(1 + Number.EPSILON)).toBeGreaterThan(0);
    expect(bindingLog(1 - Number.EPSILON / 2)).toBeLessThan(0);
    expect(Math.abs(bindingLog(1 + Number.EPSILON) - 2.2204460492503128e-16)).toBeLessThan(1e-30);
    expect(Math.abs(bindingLog(1 - Number.EPSILON / 2) + 1.1102230246251565e-16)).toBeLessThan(1e-30);
    for (const value of [0, -1, Infinity, NaN, 1e-13, 1e13]) expect(() => bindingLog(value)).toThrow();
    for (const value of [-29, 29, Infinity, NaN]) expect(() => bindingExp(value)).toThrow();
  });

  it('freshly reproduces a genuine published v1 record while new fits use v2', async () => {
    const content = await Bun.file(new URL('./fixtures/equilibrium-binding-v1.json', import.meta.url)).text();
    const saved = JSON.parse(content) as AnalysisRecord;
    expect(saved.resultId).toBe('471fb900577d2a44fcb8de7585e7890e51d0b9c6d466bc27d6fab09253445448');
    expect(saved.method.version).toBe('1');
    const legacy = await replayBindingRecord(content);
    expect(serializeAnalysisRecord(legacy)).toBe(serializeAnalysisRecord(saved));
    const fresh = await createBindingRecord(saved.inputs[0].data as string);
    expect(fresh.method.version).toBe('2'); expect(fresh.resultId).not.toBe(saved.resultId);
    expect(fresh.inputs).toEqual(saved.inputs); expect(fresh.parameters).toEqual(saved.parameters);
    expect(serializeAnalysisRecord(await replayBindingRecord(serializeAnalysisRecord(fresh)))).toBe(serializeAnalysisRecord(fresh));
    expect(() => bindingMethod('3')).toThrow('Unsupported');
  });
});

function fixtures(): string[] {
  const examples: BindingInput[] = [];
  const add = (name: string, mutate: (input: BindingInput) => void = () => {}) => {
    const input = createBindingTemplate(); input.options.gridPoints = 65;
    input.title = 'Cross-engine arithmetic control: ' + name;
    input.provenance.source = 'Explicit synthetic ' + name + ' control; no experimental biological measurements.';
    mutate(input); examples.push(input);
  };
  add('finite depletion');
  add('heterogeneous known uncertainty and noise', input => {
    const changes = [0, .02, -.03, .06, -.04, .01], sigmas = [.05, .08, .06, .05, .09, .07];
    input.csv = 'ligand_total_nM,signal,signal_sd\n' + [0, .1, .25, .5, .75, .9]
      .map((f, i) => [f * 20 + 5 * f / (1 - f), 3 + 7 * f + changes[i], sigmas[i]].join(',')).join('\n');
  });
  add('flat', input => { input.csv = 'ligand_total_nM,signal,signal_sd\n0,3,.1\n10,3,.1\n30,3,.1\n'; });
  add('decreasing', input => { input.csv = 'ligand_total_nM,signal,signal_sd\n0,9,.1\n10,5,.1\n30,2,.1\n'; });
  add('bounded', input => { input.options.kdMinNm = 6; });
  add('severe depletion', input => {
    input.csv = 'ligand_total_nM,signal,signal_sd\n' + [0, .1, .25, .5, .75, .9]
      .map(f => [f * 20 + 1e-10 * f / (1 - f), 3 + 7 * f, .05].join(',')).join('\n');
    input.options.kdMinNm = 1e-6;
  });
  add('one concentration', input => { input.csv = 'ligand_total_nM,signal,signal_sd\n8,3,.1\n8,4,.1\n8,5,.1\n'; });
  add('two concentrations', input => { input.csv = 'ligand_total_nM,signal,signal_sd\n0,3,.1\n20,8,.1\n'; });
  add('full supported search', input => { input.options.kdMinNm = 1e-12; input.options.kdMaxNm = 1e12; });
  add('narrow smallest supported bound', input => { input.options.kdMinNm = 1e-12; input.options.kdMaxNm = 1.01e-12; });
  add('narrow largest supported bound', input => { input.options.kdMinNm = 9.9e11; input.options.kdMaxNm = 1e12; });
  add('poor residual fit', input => {
    input.csv = 'ligand_total_nM,signal,signal_sd\n0,3,.05\n2.5555555555555554,3.7,.05\n6.666666666666667,4.75,.05\n15,9.5,.05\n30,8.25,.05\n63,9.3,.05\n';
  });
  return examples.map(input => '\uFEFF' + JSON.stringify(input, null, 2) + '\r\n');
}

const node = Bun.which('node');
// V8 is an independent runtime oracle, not an application runtime dependency.
// Bun-only installations skip this check explicitly rather than fake a second engine.
const crossEngineTest = node ? it : it.skip;
crossEngineTest('V8 and JavaScriptCore produce byte-identical v2 records and verify both replay directions', async () => {
  const sources = fixtures(), records: AnalysisRecord[] = [];
  for (const source of sources) records.push(await createBindingRecord(source));
  // Bundle only the small numerical core in memory. No browser, catalog,
  // persistent build output or sidecar is involved in this independent engine.
  const bundled = await Bun.build({ entrypoints: [fileURLToPath(new URL('./equilibrium-binding.ts', import.meta.url))],
    target: 'node', format: 'esm' });
  expect(bundled.success).toBe(true); expect(bundled.outputs.length).toBe(1);
  const sourceModule = await bundled.outputs[0].text();
  const program = `import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
if (!globalThis.crypto) Object.defineProperty(globalThis,'crypto',{value:webcrypto});
const request=JSON.parse(readFileSync(0,'utf8'));
const api=await import('data:text/javascript;base64,'+Buffer.from(request.module).toString('base64'));
const results=[];
for (let i=0;i<request.sources.length;i++) {
  const fresh=await api.createBindingRecord(request.sources[i]);
  const replay=await api.replayBindingRecord(JSON.stringify(request.records[i]));
  results.push({fresh,replay,tsv:api.exportBindingTsv(fresh)});
}
process.stdout.write(JSON.stringify({runtime:process.versions.v8,results}));`;
  const child = Bun.spawn([node!, '--input-type=module', '--eval', program], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  void child.stdin.write(JSON.stringify({ module: sourceModule, sources, records })); child.stdin.end();
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(errors).toBe(''); expect(code).toBe(0);
  const received = JSON.parse(output) as { runtime: string; results: Array<{ fresh: AnalysisRecord; replay: AnalysisRecord; tsv: string }> };
  expect(received.runtime.length).toBeGreaterThan(0); expect(received.results.length).toBe(records.length);
  for (let i = 0; i < records.length; i++) {
    expect(received.results[i].fresh.method.version).toBe('2');
    expect(serializeAnalysisRecord(received.results[i].fresh)).toBe(serializeAnalysisRecord(records[i]));
    expect(serializeAnalysisRecord(received.results[i].replay)).toBe(serializeAnalysisRecord(records[i]));
    expect(received.results[i].tsv).toBe(exportBindingTsv(records[i]));
    const back = await replayBindingRecord(JSON.stringify(received.results[i].fresh));
    expect(serializeAnalysisRecord(back)).toBe(serializeAnalysisRecord(records[i]));
    expect(back.inputs[0].data).toBe(sources[i]);
  }
}, 30000);
