import { describe, expect, test } from 'bun:test';
import { deterministicExp, deterministicExpm1, deterministicLog } from './deterministic-math';

describe('portable elementary arithmetic for newly versioned methods', () => {
  test('agrees with independent native elementary functions across the supported range', () => {
    for (const x of [Number.MIN_VALUE, 1e-320, 1e-300, 1e-100, 1e-12, .1, .5, 1-Number.EPSILON, 1,
      1+Number.EPSILON, 2, 10, 1e12, 1e100, 1e300, Number.MAX_VALUE]) {
      expect(Math.abs(deterministicLog(x)-Math.log(x))).toBeLessThanOrEqual(3e-15*Math.max(1,Math.abs(Math.log(x))));
    }
    for (let x=-700; x<=700; x+=.625) {
      expect(Math.abs(deterministicExp(x)/Math.exp(x)-1)).toBeLessThan(4e-15);
    }
    for (const x of [-746,-745,-744,-710,-28,-.5,-1e-10,-1e-100,-Number.MIN_VALUE,0,Number.MIN_VALUE,1e-100,1e-10,.5,28,700]) {
      const actual=deterministicExpm1(x), expected=Math.expm1(x);
      expect(Math.abs(actual-expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE,4e-15*Math.abs(expected)));
    }
    expect(deterministicLog(1)).toBe(0);
    expect(deterministicLog(0)).toBe(-Infinity);
    expect(deterministicExp(0)).toBe(1);
    expect(deterministicExp(-1e12)).toBe(0);
    expect(deterministicExp(-745)).toBe(Number.MIN_VALUE);
    expect(deterministicExpm1(-Number.MIN_VALUE)).toBe(-Number.MIN_VALUE);
  });

  test('rejects unsupported domains instead of hashing nonfinite evidence', () => {
    for (const x of [-1,NaN,Infinity]) expect(()=>deterministicLog(x)).toThrow();
    for (const x of [701,NaN,Infinity,-Infinity]) {
      expect(()=>deterministicExp(x)).toThrow(); expect(()=>deterministicExpm1(x)).toThrow();
    }
  });

  test('produces exactly identical values in Bun and Node engines', async () => {
    const entry=`import {deterministicLog as log,deterministicExp as exp,deterministicExpm1 as expm1} from ${JSON.stringify(import.meta.dir+'/deterministic-math.ts')};
      const positive=[Number.MIN_VALUE,1e-320,1e-300,1e-12,.1,.5,1-Number.EPSILON,1,1+Number.EPSILON,2,1e12,1e300,Number.MAX_VALUE];
      const exponents=[-1e12,-746,-745,-744,-710,-700,-28,-.5,-1e-100,0,1e-100,.5,28,700];
      process.stdout.write(JSON.stringify({log:positive.map(log),exp:exponents.map(exp),expm1:exponents.map(expm1)}));`;
    const built=await Bun.build({entrypoints:['portable-arithmetic-entry'],target:'node',format:'esm',write:false,plugins:[{
      name:'portable-arithmetic-test',setup(build){
        build.onResolve({filter:/^portable-arithmetic-entry$/},()=>({path:'entry',namespace:'portable-test'}));
        build.onLoad({filter:/.*/,namespace:'portable-test'},()=>({contents:entry,loader:'ts'}));
      },
    }]});
    expect(built.success).toBe(true);
    const code=await built.outputs[0].text();
    const node=Bun.spawnSync(['node','--input-type=module'],{stdin:new TextEncoder().encode(code),stdout:'pipe',stderr:'pipe'});
    const bun=Bun.spawnSync([process.execPath,'--eval',code],{stdout:'pipe',stderr:'pipe'});
    expect(new TextDecoder().decode(node.stderr)).toBe(''); expect(node.exitCode).toBe(0);
    expect(new TextDecoder().decode(bun.stderr)).toBe(''); expect(bun.exitCode).toBe(0);
    expect(new TextDecoder().decode(node.stdout)).toBe(new TextDecoder().decode(bun.stdout));
  });
});
