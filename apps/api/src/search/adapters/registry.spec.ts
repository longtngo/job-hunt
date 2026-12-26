import type { AdapterEntry } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { ADAPTER_ORDER, aiSitesAndSkip, normalizeSite } from './registry';

function entry(domain: string, outcome: AdapterEntry['outcome']): AdapterEntry {
  return { domain, outcome, observed: 0, raw: 0, found: 0, durationMs: 1, error: outcome === 'ok' ? null : 'x' };
}

describe('normalizeSite', () => {
  it('lowercases, strips scheme, path and leading www.', () => {
    expect(normalizeSite('https://www.Dice.com/jobs?q=1')).toBe('dice.com');
    expect(normalizeSite('Dice.COM')).toBe('dice.com');
    expect(normalizeSite('weworkremotely.com')).toBe('weworkremotely.com');
  });

  it('handles hostile names without throwing, keeping the safe side', () => {
    expect(normalizeSite('-dice.com')).toBe('-dice.com');
    expect(normalizeSite('dice[1].com')).toBe('dice[1].com');
    expect(normalizeSite('a|b.com')).toBe('a|b.com');
    expect(normalizeSite('star*.com')).toBe('star*.com');
    expect(normalizeSite('$dice.com')).toBe('$dice.com');
    expect(normalizeSite('dice.com\n')).toBe('dice.com'); // trimmed
    expect(normalizeSite(' https://www.dice.com:8080/path?q=1 ')).toBe('dice.com:8080'); // port survives
    expect(normalizeSite('')).toBe('');
    expect(normalizeSite('https://www.')).toBe('');
    expect(normalizeSite('//dice.com')).toBe(''); // the leading // is path: strips to empty, matches no adapter, falls to the AI prompt (safe side)
  });
});

describe('ADAPTER_ORDER', () => {
  it('is the fixed execution order', () => {
    expect(ADAPTER_ORDER).toEqual(['linkedin.com', 'greenhouse.io', 'remoteok.com', 'dice.com', 'builtin.com', 'weworkremotely.com', 'jobicy.com']);
  });
});

describe('aiSitesAndSkip', () => {
  const adapters = ['dice.com', 'remoteok.com'];

  it('empty sites -> the AI always runs', () => {
    expect(aiSitesAndSkip([], [], adapters)).toEqual({ sites: [], skipAi: false });
  });

  it('every site matched by an adapter whose entry is ok -> skipAi true, empty prompt list', () => {
    const sites = ['https://www.dice.com/jobs', 'remoteok.com'];
    const entries = [entry('dice.com', 'ok'), entry('remoteok.com', 'ok')];
    expect(aiSitesAndSkip(sites, entries, adapters)).toEqual({ sites: [], skipAi: true });
  });

  // m14: entry.domain gets the same normalization as every other side (sites, adapterDomains), so a stored
  // entry whose domain arrived in variant form still matches the site it stands for.
  it('entry domains normalize before matching: a variant-form entry domain still matches', () => {
    expect(aiSitesAndSkip(['dice.com'], [entry('https://www.Dice.com/jobs', 'ok')], adapters)).toEqual({ sites: [], skipAi: true });
  });

  it('one non-ok entry -> skipAi false and that site goes back to the prompt', () => {
    const entries = [entry('dice.com', 'error'), entry('remoteok.com', 'ok')];
    expect(aiSitesAndSkip(['dice.com', 'remoteok.com'], entries, adapters)).toEqual({ sites: ['dice.com'], skipAi: false });
  });

  it('an unmatched site is always in the prompt list', () => {
    const entries = [entry('dice.com', 'ok')];
    expect(aiSitesAndSkip(['dice.com', 'boards.greenhouse.io'], entries, adapters)).toEqual({ sites: ['boards.greenhouse.io'], skipAi: false });
  });

  it('a matched site with no entry this run falls to the prompt (safe side: the adapter never ran)', () => {
    expect(aiSitesAndSkip(['dice.com'], [], adapters)).toEqual({ sites: ['dice.com'], skipAi: false });
  });
});
