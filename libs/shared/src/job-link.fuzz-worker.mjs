// Fuzz worker for the job-link rules (invariant 5): builds 1,000 near-miss hrefs of 2,048 chars from one
// rule's own characters, matches them all, and posts the elapsed milliseconds.
//
// It runs in a worker_threads Worker because a synchronous URLPattern match cannot be interrupted: the spec
// terminates this worker on a hard timeout instead of cancelling it. It mirrors makeMatcher's host gate
// because a .mjs worker cannot import the TypeScript module; the gate is a filter, the cost is in `full.test`.
import { parentPort } from 'node:worker_threads';

const COUNT = 1000;
const LEN = 2048;
const QUERY_LEN = 48;

/** The literal characters of a component: tokens (`*`, `:name`) removed, everything else kept, de-duplicated. */
const literalChars = (component) => [...new Set(String(component ?? '').replace(/:[A-Za-z0-9_]*/g, '').replace(/\*/g, ''))];

const body = (chars, offset, length) => {
  let s = '';
  for (let i = 0; i < length; i++) s += chars[(i + offset) % chars.length];
  return s;
};

parentPort.on('message', ({ id, pattern, sample }) => {
  const host = new URL(sample).hostname;
  const pathChars = literalChars(pattern.pathname);
  if (pathChars.length === 0) pathChars.push('/');
  const searchChars = pattern.search === undefined ? null : literalChars(pattern.search);
  const query = searchChars && searchChars.length ? `?${body(searchChars, 5, QUERY_LEN)}` : '';
  const hrefs = [];
  for (let i = 0; i < COUNT; i++) {
    const pathLen = LEN - (9 + host.length) - query.length;
    hrefs.push(`https://${host}/${body(pathChars, i, pathLen)}${query}`);
  }
  const full = new URLPattern(pattern);
  const gate = pattern.hostname === undefined ? null : new URLPattern({ protocol: pattern.protocol, hostname: pattern.hostname });
  const started = performance.now();
  let hits = 0;
  for (const href of hrefs) {
    if (gate && !gate.test(`https://${host}/`)) continue;
    if (full.test(href)) hits++;
  }
  parentPort.postMessage({ id, elapsed: performance.now() - started, hits });
});