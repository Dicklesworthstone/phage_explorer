/** Independent analytic control for adapter tests, never presented as laboratory observations. */
import type { GrowthExperimentSet, GrowthFitOptions } from './growth-inference';

export function jointGrowthFixture(): GrowthExperimentSet {
  return { format: 'phage-explorer-growth', version: 2, name: 'Independent joint growth control',
    source: { kind: 'demo', description: 'Analytic one-stage release; not experimental data', reference: null },
    sharedParameters: { assumption: 'Synthetic cultures use identical infection parameters and independent known-SD observations.', reference: null },
    errorModel: 'independent-observations', experiments: [1000, 2000].map((initialInfected, index) => ({
      id: `culture-${index + 1}`, name: `Culture ${index + 1}`,
      source: { kind: 'demo', description: `Independent analytic cohort ${index + 1}`, reference: null },
      conditions: { initialBacteria: 0, initialPhage: 0, initialInfected, bacterialGrowthRate: 0,
        phageDecayRate: 0, odCellsPerMl: 8e8, stages: 1 },
      observations: [10, 20, 30].map(timeMin => ({ timeMin, type: 'PFU' as const,
        value: 50 * initialInfected * -Math.expm1(-timeMin / 10), sigma: .1 })),
    })) };
}
export function jointGrowthOptions(): GrowthFitOptions {
  return { initial: { adsorptionRate: 1e-9, latentPeriod: 10, burstSize: 30 }, freeParameters: ['burstSize'], seed: 19, starts: 1, maxIterations: 80 };
}
