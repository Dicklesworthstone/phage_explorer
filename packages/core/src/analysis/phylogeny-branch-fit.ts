/** Fixed-topology nonnegative least squares for an explicitly selected NJ tree.
 * Minimize sum_{i<j} (sum_{e on path(i,j)} length_e - distance_ij)^2,
 * with every branch length >= 0 and equal weight per observed pair.
 * Objective family: Felsenstein (1997), doi:10.1093/sysbio/46.1.101, Eq. 1.
 * Active-set family: Lawson & Hanson (1995), doi:10.1137/1.9781611971217.
 * This bounded active-set solver is not FITCH's topology search or weighting.
 */
import type { NeighborJoiningTree, PhylogenyEdge } from './aligned-phylogeny';

export interface PhylogenyBranchFit {
  method: 'unweighted-nonnegative-least-squares';
  topologyChanged: false;
  originalEdges: PhylogenyEdge[];
  originalNegativeEdges: number;
  originalResidualRMSE: number;
  originalSumSquaredResiduals: number;
  residualRMSE: number;
  sumSquaredResiduals: number;
  pairs: number;
  iterations: number;
  distanceScale: number;
  certificate: {
    normalizedStationarity: number;
    normalizedDualViolation: number;
    normalizedComplementarity: number;
    tolerance: number;
  };
}

/** Only freshly generated, unrooted bifurcating NJ topologies enter inference.
 * Validation here also prevents a malformed public caller from creating an
 * underidentified fit. Work charges share the inference/bootstrap budget.
 */
export function fitNonnegativeTreeBranches(tree: NeighborJoiningTree, taxa: readonly string[],
  distances: readonly (readonly number[])[], charge: (work: number) => void): {
    tree: NeighborJoiningTree; fit: PhylogenyBranchFit;
  } {
  const n = taxa.length, m = tree.edges.length;
  if (n < 3 || n > 64 || new Set(taxa).size !== n || tree.nodes.length !== 2 * n - 2 || m !== 2 * n - 3
    || tree.nodes.some((node, i) => node.id !== i)
    || distances.length !== n || distances.some(row => row.length !== n)) throw new Error('Branch fitting requires a bounded, fully specified unrooted NJ tree and matching distance matrix.');
  const leaves = new Map(tree.nodes.flatMap(node => node.label === null ? [] : [[node.label, node.id] as const]));
  if (leaves.size !== n || taxa.some(id => !leaves.has(id))) throw new Error('Branch-fitting taxa differ from the inferred topology.');
  const links = tree.nodes.map(() => [] as Array<{ node: number; edge: number }>);
  for (let i = 0; i < m; i++) {
    const edge = tree.edges[i];
    if (!Number.isSafeInteger(edge.a) || !Number.isSafeInteger(edge.b) || !links[edge.a] || !links[edge.b]
      || edge.a === edge.b || !Number.isFinite(edge.length)) throw new Error('Invalid inferred branch.');
    links[edge.a].push({ node: edge.b, edge: i }); links[edge.b].push({ node: edge.a, edge: i });
  }
  if (links.some((row, i) => row.length !== (tree.nodes[i].label === null ? 3 : 1))) throw new Error('Branch fitting requires an unrooted bifurcating topology.');
  const reached = new Set<number>();
  const check = (id: number, previous: number): void => {
    if (reached.has(id)) throw new Error('Branch-fitting topology contains a cycle.');
    reached.add(id);
    for (const next of links[id]) if (next.node !== previous) check(next.node, id);
  };
  check(0, -1);
  if (reached.size !== tree.nodes.length) throw new Error('Branch-fitting topology is disconnected.');
  let scale = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const distance = distances[i][j];
    if (!Number.isFinite(distance) || distance < 0 || distance > 1e6 || distance !== distances[j][i]
      || i === j && distance !== 0) throw new Error('Branch fitting requires finite symmetric nonnegative distances.');
    scale = Math.max(scale, distance);
  }
  const paths: Array<{ edges: number[]; observed: number }> = [];
  const taxonIndex = new Map(taxa.map((id, i) => [leaves.get(id)!, i]));
  for (let i = 0; i < n; i++) {
    const walk = (id: number, previous: number, edges: number[]): void => {
      const j = taxonIndex.get(id);
      if (j !== undefined && j > i) paths.push({ edges, observed: scale ? distances[i][j] / scale : 0 });
      for (const next of links[id]) if (next.node !== previous) walk(next.node, id, [...edges, next.edge]);
    };
    walk(leaves.get(taxa[i])!, -1, []);
  }
  charge(paths.reduce((sum, path) => sum + path.edges.length * (path.edges.length + 4), 0));
  const hessian = Array.from({ length: m }, () => Array<number>(m).fill(0)), rhs = Array<number>(m).fill(0);
  for (const path of paths) for (const i of path.edges) {
    rhs[i] += path.observed;
    for (const j of path.edges) hessian[i][j]++;
  }
  const rhsScale = Math.max(1, ...rhs), tolerance = 1e-10;
  const enteringTolerance = rhsScale * tolerance / 8;
  let iterations = 0, x = Array<number>(m).fill(0);
  const passive = new Set(scale ? Array.from({ length: m }, (_, i) => i) : []);
  // Each passive principal submatrix is positive definite. Do not regularize
  // a failed solve or silently replace an unidentifiable edge with a prior.
  const solve = (indices: number[]): number[] => {
    charge(indices.length ** 3 / 6 + 4 * indices.length ** 2);
    if (++iterations > 8 * m + 32) throw new Error('Nonnegative branch fitting did not converge within its iteration budget.');
    const size = indices.length, lower = Array.from({ length: size }, () => Array<number>(size).fill(0));
    const maximumDiagonal = Math.max(1, ...indices.map(i => hessian[i][i]));
    for (let i = 0; i < size; i++) for (let j = 0; j <= i; j++) {
      let value = hessian[indices[i]][indices[j]];
      for (let k = 0; k < j; k++) value -= lower[i][k] * lower[j][k];
      if (i === j) {
        if (!(value > Number.EPSILON * 128 * size * maximumDiagonal)) throw new Error('Nonnegative branch fitting is numerically unidentifiable on this topology.');
        lower[i][j] = Math.sqrt(value);
      } else lower[i][j] = value / lower[j][j];
    }
    const values = indices.map(i => rhs[i]);
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < i; j++) values[i] -= lower[i][j] * values[j];
      values[i] /= lower[i][i];
    }
    for (let i = size - 1; i >= 0; i--) {
      for (let j = i + 1; j < size; j++) values[i] -= lower[j][i] * values[j];
      values[i] /= lower[i][i];
    }
    const result = Array<number>(m).fill(0);
    indices.forEach((index, i) => { result[index] = values[i]; });
    if (result.some(value => !Number.isFinite(value))) throw new Error('Nonfinite branch-fitting solution.');
    return result;
  };
  while (scale) {
    const indices = [...passive].sort((a, b) => a - b);
    const proposed = solve(indices);
    if (indices.some(i => proposed[i] <= 0)) {
      // Move to the first constraint boundary, not to clipped NJ lengths.
      const ratios = indices.filter(i => proposed[i] <= 0).map(i => ({ i,
        value: x[i] === 0 ? 0 : x[i] / (x[i] - proposed[i]) }));
      const alpha = Math.min(...ratios.map(entry => entry.value));
      x = x.map((value, i) => value + alpha * (proposed[i] - value));
      for (const entry of ratios) if (entry.value === alpha) { x[entry.i] = 0; passive.delete(entry.i); }
      if (x.some(value => !Number.isFinite(value) || value < 0)) throw new Error('Nonnegative branch fitting lost numerical feasibility.');
      continue;
    }
    x = proposed;
    charge(m * m);
    let entering = -1, minimum = -enteringTolerance;
    for (let i = 0; i < m; i++) if (!passive.has(i)) {
      const gradient = hessian[i].reduce((sum, value, j) => sum + value * x[j], -rhs[i]);
      if (gradient < minimum) { minimum = gradient; entering = i; }
    }
    if (entering < 0) break;
    passive.add(entering);
  }
  // Recompute residuals and KKT conditions from pair paths, independently of
  // the normal-equation arithmetic used by the optimizer.
  const gradient = Array<number>(m).fill(0);
  let sse = 0, originalSse = 0;
  charge(paths.reduce((sum, path) => sum + 4 * path.edges.length, 0));
  for (const path of paths) {
    const residual = path.edges.reduce((sum, i) => sum + x[i], 0) - path.observed;
    sse += residual * residual;
    for (const i of path.edges) gradient[i] += residual;
    const original = path.edges.reduce((sum, i) => sum + tree.edges[i].length, 0) - path.observed * scale;
    originalSse += original * original;
  }
  const certificate = { normalizedStationarity: 0, normalizedDualViolation: 0, normalizedComplementarity: 0, tolerance };
  const lengthScale = Math.max(1, ...x);
  for (let i = 0; i < m; i++) {
    if (x[i] > 0) certificate.normalizedStationarity = Math.max(certificate.normalizedStationarity, Math.abs(gradient[i]) / rhsScale);
    else certificate.normalizedDualViolation = Math.max(certificate.normalizedDualViolation, Math.max(0, -gradient[i]) / rhsScale);
    certificate.normalizedComplementarity = Math.max(certificate.normalizedComplementarity, Math.abs(x[i] * gradient[i]) / (rhsScale * lengthScale));
  }
  if (Object.values(certificate).some(value => !Number.isFinite(value) || value > tolerance)
    || x.some(value => value < 0)) throw new Error('Nonnegative branch fitting failed its numerical optimality certificate.');
  const fittedSse = sse * scale * scale;
  const fittedTree = { ...tree, nodes: tree.nodes.map(node => ({ ...node })),
    edges: tree.edges.map((edge, i) => ({ ...edge, length: x[i] * scale })) };
  return { tree: fittedTree, fit: { method: 'unweighted-nonnegative-least-squares', topologyChanged: false,
    originalEdges: tree.edges.map(edge => ({ ...edge })), originalNegativeEdges: tree.edges.filter(edge => edge.length < 0).length,
    originalResidualRMSE: Math.sqrt(originalSse / paths.length), originalSumSquaredResiduals: originalSse,
    residualRMSE: Math.sqrt(fittedSse / paths.length), sumSquaredResiduals: fittedSse,
    pairs: paths.length, iterations, distanceScale: scale, certificate } };
}
