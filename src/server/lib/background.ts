/** Direct app.fetch tests may not have a Workers execution context. */
export function background(c: { executionCtx: { waitUntil(task: Promise<unknown>): void } }) {
  try {
    const ctx = c.executionCtx;
    if (ctx?.waitUntil) return (task: Promise<unknown>) => ctx.waitUntil(task);
  } catch { /* No execution context: await the task inline. */ }
  return undefined;
}
