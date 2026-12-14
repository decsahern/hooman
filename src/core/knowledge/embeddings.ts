export type EmbeddingProvider = (text: string) => number[];

const DEFAULT_EMBEDDING_DIMS = 128;

function fnv1aHash(token: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic zero-dependency dense vector embedding using signed feature
 * hashing over word unigrams, bigrams, and character 3-grams. Runs offline with
 * zero latency for re-ranking lexically grounded hits, and can be overridden
 * via `setEmbeddingProvider(...)` (e.g. with real semantic embeddings).
 */
export function computeTextEmbedding(
  text: string,
  dims: number = DEFAULT_EMBEDDING_DIMS,
): number[] {
  const vec = new Array<number>(dims).fill(0);
  const clean = text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) {
    return vec;
  }

  const addFeature = (feat: string, weight: number) => {
    const h1 = fnv1aHash(feat, 0x811c9dc5);
    const h2 = fnv1aHash(feat, 0x9e3779b9);
    const idx = h1 % dims;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  };

  const words = clean.split(" ").filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    addFeature(`w:${w}`, 2.0);
    if (i + 1 < words.length) {
      addFeature(`b:${w}_${words[i + 1]!}`, 1.5);
    }
    if (w.length >= 4) {
      for (let j = 0; j <= w.length - 3; j++) {
        addFeature(`c:${w.slice(j, j + 3)}`, 0.4);
      }
    }
  }

  let normSq = 0;
  for (const v of vec) {
    normSq += v * v;
  }
  if (normSq === 0) {
    return vec;
  }
  const norm = Math.sqrt(normSq);
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

let customProvider: EmbeddingProvider | null = null;

export function setEmbeddingProvider(provider: EmbeddingProvider | null): void {
  customProvider = provider;
}

export function hasCustomEmbeddingProvider(): boolean {
  return customProvider !== null;
}

export function embedKnowledgeText(text: string): number[] {
  return customProvider ? customProvider(text) : computeTextEmbedding(text);
}
