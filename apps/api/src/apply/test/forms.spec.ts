import { describe, expect, it } from 'vitest';
import { settled } from './forms';

// The gate emits a pass BEFORE Fetch.continueRequest, so a spec that took the pass as "the server has it" read f.sends()
// while the request was still in flight (pointerdown-in-window's race; ~/reports/job-hunt/2026-12/2026-12-18/a2-gate-pointerdown-race/).
describe('settled', () => {
  const log = (path: string) => [{ method: 'POST', url: `http://127.0.0.1:1${path}` }];
  it('a pass the server has not seen yet is not settled', () => {
    expect(settled([{ method: 'POST', path: '/x', verdict: 'pass' }], [], 'POST', '/x')).toBe(false);
  });
  it('the server seeing it settles it, pass or not', () => {
    expect(settled([{ method: 'POST', path: '/x', verdict: 'pass' }], log('/x'), 'POST', '/x')).toBe(true);
    expect(settled([], log('/x'), 'POST', '/x')).toBe(true); // an ungated leak
  });
  it('a request the gate stopped is settled without reaching the server', () => {
    expect(settled([{ method: 'POST', path: '/x', verdict: 'fail' }], [], 'POST', '/x')).toBe(true);
  });
  it('another method or path settles nothing', () => {
    expect(settled([{ method: 'GET', path: '/x', verdict: 'fail' }], log('/y'), 'POST', '/x')).toBe(false);
  });
});
