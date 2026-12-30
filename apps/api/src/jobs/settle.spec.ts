import type { Look, MatchOutput } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { aiSame, lookOf, mirror, settle } from './duplicates';

// Look order: a known post, an exact the AI called different, an exact same, an exact with no verdict, an AI same, an AI different.
const F = '2026-12-01T00:00:00.000Z';
const L: Look[] = [
  { id: 500, exact: false, via: 'post', verdict: 'same', reason: 'p', confidence: 99, foundAt: F },
  { id: 807, exact: true, via: 'title', verdict: 'different', reason: 'd', confidence: 90 },
  { id: 949, exact: true, via: 'title', verdict: 'same', reason: 's', confidence: 88 },
  { id: 983, exact: true, via: 'title', verdict: null },
  { id: 131, exact: false, via: 'ai', verdict: 'same', reason: 'a', confidence: 70 },
  { id: 222, exact: false, via: 'ai', verdict: 'different', reason: 'n', confidence: 80 },
];
const at = (id: number) => L.find((l) => l.id === id)!;
const nobody = { flaggingMe: [], closed: new Set<number>(), held: null };

let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);

describe('settle', () => {
  for (const aiMoved of [false, true]) it(`random Different/Undo sequences, aiMoved=${aiMoved}`, () => {
    const start = settle(L, { ...nobody, dismissed: [], aiMoved });
    for (let trial = 0; trial < 3000; trial++) {
      const dismissed = new Set<number>();
      for (let k = 0; k < 8; k++) {
        const r = rnd(4), id = [...L.map((l) => l.id), 999][rnd(L.length + 1)]; // 999: an id no card showed
        if (r === 0) dismissed.add(id);
        else if (r === 1) dismissed.delete(id);
        else if (r === 2) for (const l of L) dismissed.add(l.id);
        else dismissed.clear();
        const result = settle(L, { ...nobody, dismissed: [...dismissed], aiMoved });
        const asked = L.filter((l) => !dismissed.has(l.id) && (l.exact || l.via === 'post' || l.verdict === 'same'));
        expect(result.flag === null || !dismissed.has(result.flag.id)).toBe(true);
        expect(result.asked).toEqual(asked);
        expect(result.flag).toBe(result.asked[0] ?? null);
        expect(result.status).toBe(!asked.length ? 'carried' : aiMoved ? 'moved' : 'waiting');
      }
      dismissed.clear();
      expect(settle(L, { ...nobody, dismissed: [...dismissed], aiMoved })).toEqual(start);
    }
  });

  it('jobs flagging me and closed jobs are never asked', () => {
    const r = settle(L, { dismissed: [], flaggingMe: [500], closed: new Set([807]), held: null, aiMoved: false });
    expect(r.flag?.id).toBe(949);
    expect(r.asked.map((l) => l.id)).toEqual([949, 983, 131]);
  });

  // The flagged job's re-check failed: the failed call says nothing, so the flag stays where it was.
  it('the held look with no verdict stays asked, ahead of a later AI same; only that look, and only while it is open', () => {
    const failed: Look = { id: 1, exact: false, via: 'ai', verdict: null };
    const looks: Look[] = [failed, { id: 2, exact: false, via: 'ai', verdict: 'same' }];
    const s = { ...nobody, dismissed: [], held: 1, aiMoved: false };
    expect([settle(looks, s).flag?.id, settle(looks, s).asked.map((l) => l.id)]).toEqual([1, [1, 2]]);
    expect(settle(looks, { ...s, held: null }).flag?.id).toBe(2);
    expect(settle([failed], { ...s, held: 9 }).flag).toBeNull(); // some other job is held
    expect(settle([{ ...failed, verdict: 'different' }], s).flag).toBeNull(); // an answer of the judge, not a failure
    expect(settle([{ ...failed, verdict: 'unsure' }], s).flag).toBeNull();
    for (const gone of [{ dismissed: [1] }, { flaggingMe: [1] }, { closed: new Set([1]) }]) expect(settle([failed], { ...s, ...gone }).flag).toBeNull();
  });
});

describe('looks', () => {
  it('aiSame: a known post, or a same verdict', () => {
    expect(aiSame({ id: 1, exact: false, via: 'post', verdict: null })).toBe(true);
    expect(aiSame(at(131))).toBe(true);
    expect([at(807), at(983), at(222), { ...at(222), verdict: 'unsure' as const }].map(aiSame)).toEqual([false, false, false, false]);
  });

  it('mirror: AI same or post names copyOf; otherwise copyOf null with the flag\'s own verdict', () => {
    expect(mirror(at(949))).toEqual({ copyOf: 949, reason: 's', confidence: 88 });
    expect(mirror(at(500))).toEqual({ copyOf: 500, reason: 'p', confidence: 99, knownPost: { foundAt: F } });
    expect(mirror(at(807))).toEqual({ copyOf: null, verdict: 'different', reason: 'd', confidence: 90 });
    expect(mirror({ ...at(807), verdict: 'unsure' })).toEqual({ copyOf: null, verdict: 'unsure', reason: 'd', confidence: 90 });
    expect(mirror(at(983))).toStrictEqual({ copyOf: null });
    expect(mirror(null)).toStrictEqual({ copyOf: null });
    for (const l of L) expect(mirror(l).verdict).not.toBe('same');
  });

  it('lookOf: new rows read the look; legacy rows are built as view() does', () => {
    const row: MatchOutput = { copyOf: 131, checked: [131, 758], failed: false, verdict: 'different', looks: L };
    expect(lookOf(row, 949)).toBe(at(949));
    expect(lookOf({ ...row, looks: [] }, 131)).toBeUndefined(); // a new row never falls back to the legacy rule
    const old: MatchOutput = { copyOf: 131, checked: [131], failed: false, confidence: 63, reason: 'r' };
    expect(lookOf(old, 131)).toEqual({ id: 131, exact: false, via: 'ai', verdict: 'same', confidence: 63, reason: 'r' });
    expect(lookOf({ ...old, knownPost: { foundAt: F } }, 131)).toEqual({ id: 131, exact: false, via: 'post', verdict: 'same', confidence: 63, reason: 'r', foundAt: F });
    const m976: MatchOutput = { copyOf: null, checked: [758], failed: false, verdict: 'different', confidence: 72, reason: 'x' };
    expect(lookOf(m976, 758)).toEqual({ id: 758, exact: true, via: 'title', verdict: 'different', confidence: 72, reason: 'x' });
    expect(lookOf(m976, 759)).toBeUndefined(); // not checked
    expect(lookOf({ copyOf: null, checked: [758], failed: false }, 758)).toBeUndefined(); // checked, no verdict
    expect(lookOf(m976, null)).toBeUndefined();
    expect(lookOf(null, 1)).toBeUndefined();
  });
});
