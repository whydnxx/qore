import type { Env, Module } from './kernel.ts';

/**
 * Runs the background work of every module every few seconds. Each module waits only for itself, so one that is slow,
 * say because a server it asks does not answer, does not hold up the others. Returns a function that stops it.
 */
export function startBackground(env: Env, modules: Module[], everyMs = 5000) {
  const busy = new Set<string>();
  const timer = setInterval(() => {
    for (const m of modules) {
      if (!m.tick || busy.has(m.name)) continue;
      busy.add(m.name);
      m.tick(env)
        .catch((e) => console.error(`${m.name} background work:`, e))
        .finally(() => busy.delete(m.name));
    }
  }, everyMs);
  return () => clearInterval(timer);
}
