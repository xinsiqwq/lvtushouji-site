/**
 * Shared Cloudflare D1 chunked `IN (...)` query helper.
 *
 * Cloudflare D1 enforces a hard 100 bound-parameter limit per prepared SQL statement.
 * Keeping every chunk <= 80 leaves ample headroom for additional bound parameters
 * (such as tenant/user/album/kind filters) while batching multi-chunk reads in one
 * D1 round-trip via `db.batch(...)`.
 */

export const D1_IN_BATCH_SIZE = 80;

export function uniqueNonEmptyStrings(values: Iterable<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function chunkValues<T>(values: readonly T[], chunkSize = D1_IN_BATCH_SIZE): T[][] {
  if (values.length === 0) return [];
  const size = Math.max(1, Math.min(D1_IN_BATCH_SIZE, Math.trunc(chunkSize)));
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
}

export function placeholders(count: number): string {
  if (count <= 0) {
    throw new Error('placeholders() requires count > 0');
  }
  return new Array<string>(count).fill('?').join(', ');
}

export async function queryInChunks<T, V = string>(
  db: D1Database,
  values: readonly V[],
  buildStatement: (chunk: readonly V[], ph: string) => D1PreparedStatement,
  chunkSize = D1_IN_BATCH_SIZE,
): Promise<T[]> {
  if (values.length === 0) return [];
  const chunks = chunkValues(values, chunkSize);
  if (chunks.length === 1) {
    const chunk = chunks[0];
    const res = await buildStatement(chunk, placeholders(chunk.length)).all<T>();
    return res.results ?? [];
  }
  const statements = chunks.map((chunk) => buildStatement(chunk, placeholders(chunk.length)));
  const results = await db.batch<T>(statements);
  const rows: T[] = [];
  for (const res of results) {
    if (res.results && res.results.length > 0) {
      rows.push(...res.results);
    }
  }
  return rows;
}

export async function runInChunks<V = string>(
  db: D1Database,
  values: readonly V[],
  buildStatement: (chunk: readonly V[], ph: string) => D1PreparedStatement,
  chunkSize = D1_IN_BATCH_SIZE,
): Promise<void> {
  if (values.length === 0) return;
  const chunks = chunkValues(values, chunkSize);
  if (chunks.length === 1) {
    const chunk = chunks[0];
    await buildStatement(chunk, placeholders(chunk.length)).run();
    return;
  }
  const statements = chunks.map((chunk) => buildStatement(chunk, placeholders(chunk.length)));
  await db.batch(statements);
}
