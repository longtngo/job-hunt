// A malformed stored run output never breaks the list: one bad row neutralises its own field, the other jobs list as usual, and it is logged once.
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@jh/shared';
import { makeFixture, scoreOut, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(() => {
  vi.restoreAllMocks();
  f.cleanup();
});

const mk = (url: string) => f.svc.create([url], false).created[0].id;
const readOut = (over: Record<string, unknown> = {}) => ({
  companyName: 'Acme', positionTitle: 'Engineer', location: 'Remote', workMode: 'Remote', salary: '$100k', technologies: ['ts'], description: 'd',
  benefits: [], companyClaims: [], postedBy: [], employer: null, ...over,
});
const raw = (jobId: number, kind: 'read' | 'score', json: string) => seedRun(f, { jobId, kind, state: 'done', outputRaw: json });

describe('list() with a malformed stored row', () => {
  let good: number;
  beforeEach(() => {
    good = mk('https://good.com/j/1');
    seedRun(f, { jobId: good, kind: 'read', state: 'done', output: readOut() });
    seedRun(f, { jobId: good, kind: 'score', state: 'done', output: scoreOut(8) });
  });
  const goodRow = () => f.svc.list().jobs.find((j) => j.id === good);

  it.each([
    ['a number', '5', null],
    ['a string', '"x"', null],
    ['an array', '[1,2]', null],
    ['true', 'true', null],
    ['null', 'null', null],
    ['not JSON', '{oops', null],
    ['no arrays', '{"score":7}', 7],
    ['a string score', '{"score":"high","rationale":"r","strengths":[],"gaps":[],"dealbreakersHit":[]}', null],
    ['a non-array dealbreakersHit', '{"score":7,"rationale":"r","strengths":[],"gaps":[],"dealbreakersHit":5}', 7],
    ['a non-string rationale', '{"score":7,"rationale":{"a":1},"strengths":[],"gaps":[],"dealbreakersHit":[]}', 7],
    ['a non-object breakdown', '{"score":7,"rationale":"r","strengths":[],"gaps":[],"dealbreakersHit":[],"breakdown":5}', 7],
  ])('a score output that is %s: the list answers, a bad field reads as empty (a score with no number reads as none) and the good job is untouched', (_n, json, score) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    raw(bad, 'score', json);
    const list = f.svc.list();
    expect(list.jobs).toHaveLength(2);
    expect(list.jobs.find((j) => j.id === bad)?.company).toBe('Acme');
    expect(list.jobs.find((j) => j.id === bad)?.score).toBe(score);
    expect(goodRow()?.score).toBe(8);
  });

  it.each([
    ['a number', '5'],
    ['an object', '{"a":1}'],
    ['an array', '["$1"]'],
    ['true', 'true'],
  ])('a salary that is %s: the card shows no salary and the list answers', (_n, v) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut({ salary: JSON.parse(v) }) });
    const row = f.svc.list().jobs.find((j) => j.id === bad)!;
    expect(row.title).toBe('Engineer');
    expect(row.salary).toBe(copy.notListed);
    expect(row.salaryShort).toBe(copy.notListed);
    expect(goodRow()?.salary).toBe('$100k');
  });

  it.each([
    ['a number', '5'],
    ['a string', '"x"'],
    ['an array', '[]'],
    ['null', 'null'],
  ])('a read output that is %s: the list answers', (_n, json) => {
    const bad = mk('https://bad.com/j/2');
    raw(bad, 'read', json);
    expect(f.svc.list().jobs).toHaveLength(2);
    expect(f.svc.detail(bad).id).toBe(bad);
  });

  it.each([
    ['location', { location: 7 }],
    ['title', { positionTitle: {} }],
    ['technologies', { technologies: 'ts' }],
    ['technologies items', { technologies: [1, null, 'ok'] }],
    ['work mode', { workMode: 3 }],
    ['postedBy', { postedBy: 'x' }],
    ['postedBy items', { postedBy: [5, { name: 7 }] }],
    ['company', { companyName: 9 }],
  ])('a non-conforming %s in a read output: the list and the detail answer', (_n, over) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut(over) });
    seedRun(f, { jobId: bad, kind: 'score', state: 'done', output: scoreOut(6) });
    expect(f.svc.list().jobs).toHaveLength(2);
    expect(f.svc.detail(bad).id).toBe(bad);
  });

  it.each([['not JSON', '{oops'], ['an object', '{"a":1}'], ['a list of numbers', '[1,2]'], ['a number', '5']])('a round whose people column is %s: the detail answers with no such people', (_n, people) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    f.handle.sqlite.prepare("INSERT INTO rounds (job_id, n, kind, people_json) VALUES (?, 1, 'Phone', ?)").run(bad, people);
    expect(f.svc.detail(bad).rounds.map((r) => r.people)).toEqual([[]]);
  });

  it('a score of Infinity (1e999 in the stored JSON) is no score', () => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    raw(bad, 'score', '{"score":1e999,"rationale":"r","strengths":[],"gaps":[],"dealbreakersHit":[]}');
    expect(f.svc.list().jobs.find((j) => j.id === bad)?.score).toBeNull();
  });

  it.each([
    ['a client with a non-string name', { client: { name: 5, how: 'post' } }],
    ['a client that is a number', { client: 5 }],
    ['a client that is an array', { client: ['x'] }],
    ['facts that are a number', { facts: 5 }],
    ['facts with non-object items', { facts: [5, { key: 'size' }], client: null }],
    ['a company key that is a number', { companyKey: 5, client: { name: 'X', how: 'search' } }],
    ['a why that is an object', { why: {}, client: null }],
  ])('a research output with %s: the list and the detail answer', (_n, o) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    seedRun(f, { jobId: bad, kind: 'research', state: 'done', output: o });
    expect(f.svc.list().jobs).toHaveLength(2);
    expect(f.svc.detail(bad).id).toBe(bad);
  });

  it('a research client with a non-string name reads as no client, as a null client does', () => {
    const make = (client: unknown) => {
      const id = mk(`https://x.com/j/${Math.random()}`);
      seedRun(f, { jobId: id, kind: 'read', state: 'done', output: readOut() });
      seedRun(f, { jobId: id, kind: 'research', state: 'done', output: { client, facts: [] } });
      return f.svc.list().jobs.find((j) => j.id === id)?.company;
    };
    expect(make({ name: 5, how: 'search' })).toBe(make(null));
  });

  it.each([
    ['a number', 5],
    ['a string verdict', { obviousMisfit: 'yes', reason: 'r' }],
    ['a reason that is a number', { obviousMisfit: true, reason: 3 }],
  ])('a screen output that is %s: the list and the detail answer', (_n, o) => {
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    seedRun(f, { jobId: bad, kind: 'screen', state: 'done', output: o });
    expect(f.svc.list().jobs).toHaveLength(2);
    expect(f.svc.detail(bad).id).toBe(bad);
  });

  it('a valid output of an old shape (no breakdown, no postedBy) is silent', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const old = mk('https://old.com/j/3');
    const { postedBy: _p, employer: _e, ...oldRead } = readOut();
    seedRun(f, { jobId: old, kind: 'read', state: 'done', output: { ...oldRead, salary: '$1' } });
    seedRun(f, { jobId: old, kind: 'score', state: 'done', output: scoreOut(5) });
    f.svc.list();
    expect(warn.mock.calls.filter((c) => JSON.stringify(c[0]).includes('malformed-output'))).toEqual([]);
  });

  it('logs a malformed row once, not on every list', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const bad = mk('https://bad.com/j/2');
    seedRun(f, { jobId: bad, kind: 'read', state: 'done', output: readOut() });
    raw(bad, 'score', '"logged-once-sample"'); // a value no other test stores: the once-set is per process
    f.svc.list();
    f.svc.list();
    f.svc.detail(bad);
    const hits = warn.mock.calls.filter((c) => JSON.stringify(c[0]).includes('malformed-output'));
    expect(hits).toHaveLength(1);
  });
});
