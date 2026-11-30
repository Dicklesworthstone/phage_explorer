/**
 * packages/core/src/embedding-index.ts
 *
 * Reusable in-memory vector index for cosine nearest-neighbor search.
 * Designed for protein fold embeddings (ESM2 320d, k-mer hash, etc.).
 */

export interface IndexedEmbedding<T = Record<string, unknown>> {
  id: string | number;
  vector: Float32Array | number[];
  metadata?: T;
}

export interface NearestNeighborHit<T = Record<string, unknown>> {
  id: string | number;
  distance: number; // Cosine distance: 1 - cosine_similarity in [0, 2]
  similarity: number; // Cosine similarity in [-1, 1]
  metadata?: T;
}

/** Own a normalized copy without squaring the input's potentially extreme scale. */
function normalizedVector(vector: Float32Array | number[], dimensions?: number): Float64Array {
  if ((!Array.isArray(vector) && !(vector instanceof Float32Array)) || vector.length === 0) {
    throw new Error('Cosine comparison requires a nonempty embedding vector.');
  }
  if (dimensions !== undefined && vector.length !== dimensions) {
    throw new Error(`Embedding dimension mismatch: expected ${dimensions}, received ${vector.length}.`);
  }
  let scale = 0;
  for (let i = 0; i < vector.length; i++) {
    if (!Number.isFinite(vector[i])) throw new Error('Embedding vector components must be finite numbers.');
    scale = Math.max(scale, Math.abs(vector[i]));
  }
  if (scale === 0) throw new Error('Cosine comparison is undefined for a zero embedding vector.');

  const result = new Float64Array(vector.length);
  let squaredNorm = 0;
  for (let i = 0; i < vector.length; i++) {
    result[i] = vector[i] / scale;
    squaredNorm += result[i] * result[i];
  }
  const norm = Math.sqrt(squaredNorm);
  for (let i = 0; i < result.length; i++) result[i] /= norm;
  return result;
}

function unitCosine(a: Float64Array, b: Float64Array): number {
  let sum = 0, correction = 0, identical = true, opposite = true;
  for (let i = 0; i < a.length; i++) {
    identical = identical && a[i] === b[i];
    opposite = opposite && a[i] === -b[i];
    const product = a[i] * b[i], next = sum + product;
    correction += Math.abs(sum) >= Math.abs(product) ? (sum - next) + product : (product - next) + sum;
    sum = next;
  }
  // Preserve exact equality at a zero-distance cutoff despite norm rounding.
  if (identical) return 1;
  if (opposite) return -1;
  return Math.max(-1, Math.min(1, sum + correction));
}

function compareIds(a: string | number, b: string | number): number {
  if (typeof a === 'number') return typeof b === 'number' ? a - b : -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export class EmbeddingIndex<T = Record<string, unknown>> {
  private items: Array<{
    id: string | number;
    vector: Float64Array;
    metadata?: T;
  }> = [];

  private idMap = new Map<string | number, number>();
  private dimensions: number | undefined;

  /**
   * Add an owned vector snapshot. Invalid input never replaces an existing item.
   * One index represents one dimension/model space; model identity is the caller's responsibility.
   */
  public add(id: string | number, vector: Float32Array | number[], metadata?: T): void {
    this.addMany([{ id, vector, metadata }]);
  }

  /**
   * Validate the complete batch before publishing any additions or replacements.
   */
  public addMany(items: Array<IndexedEmbedding<T>>): void {
    let dimensions = this.dimensions;
    const prepared = items.map(item => {
      if (typeof item.id !== 'string' && (typeof item.id !== 'number' || !Number.isFinite(item.id))) {
        throw new Error('Embedding IDs must be strings or finite numbers.');
      }
      const vector = normalizedVector(item.vector, dimensions);
      dimensions = vector.length;
      return { id: item.id, vector, metadata: item.metadata };
    });
    for (const entry of prepared) {
      const existingIdx = this.idMap.get(entry.id);
      if (existingIdx !== undefined) this.items[existingIdx] = entry;
      else {
        this.idMap.set(entry.id, this.items.length);
        this.items.push(entry);
      }
    }
    this.dimensions = dimensions;
  }

  /**
   * Search for the k nearest neighbors to a query vector.
   *
   * @param query Vector to search against.
   * @param k Maximum number of neighbors to return (default: 5).
   * @param maxDistance Maximum cosine distance threshold to include.
   */
  public search(
    query: Float32Array | number[],
    k = 5,
    maxDistance = Infinity
  ): Array<NearestNeighborHit<T>> {
    if (!Number.isSafeInteger(k)) throw new Error('Neighbor count must be a safe integer.');
    if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
      throw new Error('Maximum cosine distance must be nonnegative (or Infinity).');
    }
    const qVec = normalizedVector(query, this.dimensions);
    if (this.items.length === 0 || k <= 0) {
      return [];
    }

    const hits: Array<NearestNeighborHit<T>> = [];

    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      const similarity = unitCosine(qVec, item.vector);
      const distance = 1 - similarity;

      if (distance <= maxDistance) {
        hits.push({
          id: item.id,
          distance,
          similarity,
          metadata: item.metadata,
        });
      }
    }

    // IDs break exact-distance ties independently of insertion order.
    hits.sort((a, b) => a.distance - b.distance || compareIds(a.id, b.id));
    return hits.slice(0, k);
  }

  /**
   * Number of items in the index.
   */
  public size(): number {
    return this.items.length;
  }

  /**
   * Clear all items from the index.
   */
  public clear(): void {
    this.items = [];
    this.idMap.clear();
    this.dimensions = undefined;
  }

  /**
   * Check if index contains an item by ID.
   */
  public has(id: string | number): boolean {
    return this.idMap.has(id);
  }

  /**
   * Cosine distance for equally sized, finite, nonzero vectors. Invalid inputs
   * throw rather than becoming perfect matches through truncation or arbitrary norms.
   */
  public static cosineDistance(a: Float32Array | number[], b: Float32Array | number[]): number {
    const left = normalizedVector(a), right = normalizedVector(b, left.length);
    return 1 - unitCosine(left, right);
  }
}
