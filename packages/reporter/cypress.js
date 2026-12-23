// @ts-check
'use strict';
const { Client } = require('./client.js');

/** @type {Record<string, string>} */
const STATUS = { passed: 'passed', failed: 'failed', pending: 'skipped', skipped: 'skipped' };

/**
 * Call this from setupNodeEvents. Results are sent after each spec, during "cypress run".
 * Cypress keeps one handler per event, so if you have your own for these three, call the returned ones from them.
 * @param {(event: string, handler: (...args: any[]) => any) => void} on
 * @param {import('./client.js').Options} [options]
 */
function qore(on, options) {
  const client = new Client(options);
  const handlers = {
    'before:run': () => client.start(),
    'after:spec': (/** @type {any} */ spec, /** @type {any} */ results) => {
      if (results?.error && !results.tests?.length)
        client.add({ title: `${spec.relative} could not run`, status: 'failed', message: String(results.error) });
      for (const t of results?.tests ?? [])
        client.add({
          // Without the file, to match what Mocha's own reports say.
          title: t.title.join(' '),
          status: STATUS[t.state] ?? 'failed',
          message: String(t.displayError ?? '').slice(0, 20_000),
          durationMs: t.duration ?? null,
          flaky: t.state === 'passed' && t.attempts?.length > 1,
        });
      client.flush();
    },
    'after:run': () => client.done(),
  };
  for (const [event, handler] of Object.entries(handlers)) on(event, handler);
  return handlers;
}
exports.qore = qore;
