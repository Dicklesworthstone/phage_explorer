/** Stateless browser RPC adapter over the shared seeded simulation engine. */
import { initializeSeededSimulation, advanceSeededSimulation, getSimulationRandomState } from '../../../core/src/simulation-experiment';
import type { Simulation, SimState, SimulationId, SimulationWorkerAPI } from './types';

export const MAX_SIMULATION_BATCH_STEPS = 1000;

/** Each worker owns its registry; every run carries its own random checkpoint. */
export function createSimulationAPI(simulations: Simulation[]): SimulationWorkerAPI {
  const registry = new Map(simulations.map(simulation => [simulation.id, simulation]));
  const lookup = (id: SimulationId): Simulation => {
    const simulation = registry.get(id);
    if (!simulation) throw new Error(`Unknown simulation: ${id}`);
    return simulation;
  };
  return {
    async init({ simId, ...input }) {
      return initializeSeededSimulation(lookup(simId), input);
    },
    async step({ state, dt }) {
      return advanceSeededSimulation(lookup(state.type), state, dt);
    },
    async stepBatch(state, dt, steps): Promise<SimState[]> {
      if (!Number.isFinite(dt) || dt <= 0) throw new Error('Simulation time delta must be positive and finite.');
      if (!Number.isSafeInteger(steps) || steps < 0 || steps > MAX_SIMULATION_BATCH_STEPS) {
        throw new Error(`Simulation batch must contain 0–${MAX_SIMULATION_BATCH_STEPS} steps.`);
      }
      const simulation = lookup(state.type);
      getSimulationRandomState(state);
      const results: SimState[] = [];
      let current = state;
      for (let i = 0; i < steps; i++) {
        current = advanceSeededSimulation(simulation, current, dt);
        results.push(current);
      }
      return results;
    },
    async getMetadata(simId) {
      const simulation = lookup(simId);
      return { name: simulation.name, description: simulation.description, parameters: structuredClone(simulation.parameters) };
    },
  };
}
