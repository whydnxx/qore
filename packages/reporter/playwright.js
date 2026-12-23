// @ts-check
'use strict';
const { Client } = require('./client.js');

/** @type {Record<string, string>} */
const STATUS = { expected: 'passed', flaky: 'passed', unexpected: 'failed', skipped: 'skipped' };

class QoreReporter {
  /** @param {import('./client.js').Options} [options] */
  constructor(options) {
    this.client = new Client(options);
    /** @type {Set<string>} */ this.sent = new Set();
  }
  printsToStdio() {
    return false;
  }
  /** @param {any} _config @param {any} suite */
  onBegin(_config, suite) {
    this.suite = suite;
    this.client.start();
  }
  /** @param {any} test @param {any} result */
  onTestEnd(test, result) {
    // Called for each attempt. A failure that will be retried is not the test's result yet.
    if (test.outcome() === 'unexpected' && result.status !== 'interrupted' && result.retry < test.retries) return;
    this.send(test);
  }
  /** @param {any} test */
  send(test) {
    if (this.sent.has(test.id)) return;
    this.sent.add(test.id);
    // ['', project, file, ...groups, title], the same parts that Playwright's JUnit and JSON reports use.
    const [, variant, file, ...titles] = test.titlePath(),
      outcome = test.outcome(),
      last = test.results.at(-1),
      error = test.results.find((/** @type {any} */ r) => r.error)?.error;
    this.client.add({
      title: titles.join(' › '),
      file,
      variant: variant || undefined,
      status: STATUS[outcome] ?? 'failed',
      message:
        outcome === 'unexpected' || outcome === 'flaky'
          ? String(error?.stack ?? error?.message ?? error?.value ?? '').slice(0, 20_000)
          : '',
      durationMs: last?.duration ?? null,
      flaky: outcome === 'flaky',
      refs: [
        ...(test.tags ?? []),
        ...test.annotations
          .filter((/** @type {any} */ a) => a.type === 'qore')
          .map((/** @type {any} */ a) => String(a.description ?? '')),
      ],
    });
  }
  async onEnd() {
    // Retries that never ran, because the run was stopped or hit its failure limit.
    for (const t of this.suite?.allTests() ?? []) if (t.results.length) this.send(t);
    await this.client.done();
  }
}
module.exports = QoreReporter;
