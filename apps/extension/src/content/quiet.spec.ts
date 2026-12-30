// @vitest-environment jsdom
// What the top document tells a frame's fill about itself (fill-quiet).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notePress, noteKey, ours, quietNow } from './submit-guard';

const g = globalThis as { jhKeyAt?: number; jhPressed?: number };
let now = 0;
beforeEach(() => {
  now = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  delete g.jhKeyAt;
  delete g.jhPressed;
  document.body.innerHTML = '<input id="i"><textarea id="t"></textarea><button id="b">Go</button><input type="checkbox" id="c"><div id="h"></div>';
});
afterEach(() => vi.restoreAllMocks());

const focus = (id: string) => document.getElementById(id)!.focus();

describe('quietNow', () => {
  it.each([['b', true], ['c', true], ['i', false], ['t', false]])('the cursor on %s: %s', (id, quiet) => {
    focus(id);
    expect(quietNow()).toBe(quiet);
  });

  it('a field inside an open shadow root counts', () => {
    const root = document.getElementById('h')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<input>';
    root.querySelector('input')!.focus();
    expect(quietNow()).toBe(false);
  });

  it('not within a second of the person’s key', () => {
    noteKey({ isTrusted: true });
    now += 999;
    expect(quietNow()).toBe(false);
    now += 1;
    expect(quietNow()).toBe(true);
  });

  it('a made-up key and one of ours say nothing', () => {
    noteKey({ isTrusted: false });
    ours(() => noteKey({ isTrusted: true }));
    expect(quietNow()).toBe(true);
  });

  it('not within 5 s of a press on a button of the page', () => {
    notePress({ isTrusted: true, type: 'click', composedPath: () => [document.getElementById('b')!] });
    expect(quietNow()).toBe(false);
    now += 5_000;
    expect(quietNow()).toBe(true);
  });
});
