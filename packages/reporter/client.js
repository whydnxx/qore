// @ts-check
'use strict';

/**
 * @typedef {object} Options
 * @property {string} [url] Address of QORE. Default: QORE_URL
 * @property {string} [token] An API token with the Tester role. Default: QORE_TOKEN. Keep it out of your code.
 * @property {string} [project] The project's key. Default: QORE_PROJECT
 * @property {string} [run] A name for the new run. Default: QORE_RUN_NAME
 * @property {string | number} [runNumber] Add to this open run instead of starting one. Default: QORE_RUN
 * @property {string} [environment] Default: QORE_ENVIRONMENT
 * @property {boolean} [createMissing] Create a case for each test that matches none
 * @property {boolean} [finish] Finish the run at the end. Default: true for a run this reporter started
 */

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const flag = (/** @type {string | undefined} */ v) => (v ? v === 'true' || v === '1' : undefined);

/** Sends results in small batches. Trouble with QORE is printed and never fails the tests. */
class Client {
  /** @param {Options} options */
  constructor(options = {}) {
    const env = process.env;
    this.url = (options.url || env.QORE_URL || '').replace(/\/+$/, '');
    this.token = options.token || env.QORE_TOKEN || '';
    this.project = options.project || env.QORE_PROJECT || '';
    this.name = options.run || env.QORE_RUN_NAME || 'Automated tests';
    this.number = Number(options.runNumber || env.QORE_RUN) || 0;
    this.environment = options.environment || env.QORE_ENVIRONMENT || '';
    this.createMissing = options.createMissing ?? flag(env.QORE_CREATE_MISSING) ?? false;
    this.finish = options.finish ?? flag(env.QORE_FINISH) ?? !this.number;
    /** @type {object[]} */ this.waiting = [];
    this.sent = 0;
    this.unmatched = 0;
    this.link = '';
    this.off = '';
    const missing = [
      ['QORE_URL', this.url],
      ['QORE_TOKEN', this.token],
      ['QORE_PROJECT', this.project],
    ].filter(([, v]) => !v);
    if (missing.length) this.off = `set ${missing.map(([k]) => k).join(', ')} to send results`;
    this.work = Promise.resolve();
  }
  /** @param {string} path @param {object} [body] @returns {Promise<any>} */
  async post(path, body) {
    for (let attempt = 1; ; attempt++) {
      let problem;
      try {
        const r = await fetch(`${this.url}/api/v1/projects/${encodeURIComponent(this.project)}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
          signal: AbortSignal.timeout(30_000),
        });
        const data = await r.json().catch(() => undefined);
        if (r.ok) return data;
        problem = new Error(data?.error?.message ?? `QORE answered with error ${r.status}`);
        if (r.status < 500 && r.status !== 429) throw Object.assign(problem, { final: true });
      } catch (e) {
        if (/** @type {any} */ (e).final) throw e;
        problem = /** @type {Error} */ (e);
      }
      if (attempt === 4) throw problem;
      await wait(500 * 2 ** attempt);
    }
  }
  start() {
    if (this.off) return this.say(this.off);
    if (!this.number)
      this.queue(async () => {
        const run = await this.post('/automation/runs', { name: this.name, environment: this.environment });
        this.number = run.number;
        this.link = run.url;
        this.say(`results are going to ${run.url}`);
      });
  }
  /** @param {object} result */
  add(result) {
    if (this.off) return;
    this.waiting.push(result);
    if (this.waiting.length >= 100) this.flush();
    // Unref'd, so a waiting batch never keeps the test process alive. done() sends what is left.
    else this.timer ??= setTimeout(() => this.flush(), 1500).unref();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const results = this.waiting.splice(0);
    for (let i = 0; i < results.length; i += 500) {
      const batch = results.slice(i, i + 500);
      this.queue(async () => {
        const r = await this.post(`/runs/${this.number}/automation/results`, {
          results: batch,
          createMissing: this.createMissing,
        });
        this.sent += batch.length;
        this.unmatched += r.unmatched;
      });
    }
  }
  /** One request at a time, in order. @param {() => Promise<void>} job */
  queue(job) {
    this.work = this.work.then(async () => {
      if (this.off) return;
      try {
        await job();
      } catch (e) {
        this.off = `stopped sending results. ${/** @type {Error} */ (e).message}`;
        this.say(this.off);
      }
    });
  }
  async done() {
    if (this.off) return;
    this.flush();
    if (this.finish)
      this.queue(async () => {
        await this.post(`/runs/${this.number}/automation/finish`);
      });
    await this.work;
    if (!this.off)
      this.say(
        `sent ${this.sent} results${this.unmatched ? '. Some tests have no case yet: see Automation, Tests to match' : ''}. ${this.link}`,
      );
  }
  /** @param {string} message */
  say(message) {
    console.log(`QORE: ${message}`);
  }
}
module.exports = { Client };
