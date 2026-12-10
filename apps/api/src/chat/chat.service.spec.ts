import { describe, expect, it } from 'vitest';
import type { JobDetail } from '@jh/shared';
import { chatJobOf, historyOf, type ChatRow } from './chat.service';

let n = 0;
const row = (role: 'user' | 'assistant', text: string, outcome: ChatRow['outcome'] = role === 'user' ? null : 'done'): ChatRow =>
  ({ id: ++n, jobId: 1, role, text, outcome, error: null, costUsd: null, traceJson: null, createdAt: new Date(0) });

describe('historyOf', () => {
  it('a stopped reply of only whitespace is not an answered turn', () => {
    const rows = [row('user', 'a'), row('assistant', '\n  ', 'stopped'), row('user', 'b')];
    expect(historyOf(rows, rows[2])).toEqual([{ role: 'user', content: 'b' }]);
  });

  it('50 pairs of 10,000 chars + an 8,000 question: within 60,000, newest pairs kept, contiguous, each cut to 8,000', () => {
    const rows: ChatRow[] = [];
    for (let i = 0; i < 50; i++) rows.push(row('user', `u${i}`.padEnd(10_000, 'x')), row('assistant', `a${i}`.padEnd(10_000, 'y')));
    const q = row('user', 'q'.repeat(8000));
    rows.push(q);
    const h = historyOf(rows, q);
    expect(h.reduce((s, m) => s + m.content.length, 0)).toBeLessThanOrEqual(60_000);
    expect(h).toHaveLength(7); // 3 pairs of 16,000 + the question
    expect(h.every((m) => m.content.length <= 8000)).toBe(true);
    expect(h.slice(0, 2).map((m) => m.content.slice(0, 3))).toEqual(['u47', 'a47']);
    expect(h.at(-3)!.content.slice(0, 3)).toBe('u49');
    expect(h.at(-1)).toEqual({ role: 'user', content: q.text });
  });

  it('a pair that does not fit ends the history: a smaller older pair is not skipped to', () => {
    const big = (c: string) => [row('user', c.repeat(8000)), row('assistant', c.toUpperCase().repeat(8000))];
    const rows = [row('user', 't'), row('assistant', 't'), row('user', 'm'.repeat(3000)), row('assistant', 'm'.repeat(3000)), ...big('a'), ...big('b'), ...big('c')];
    const q = row('user', 'q'.repeat(8000));
    rows.push(q);
    expect(historyOf(rows, q).map((m) => m.content[0])).toEqual(['a', 'A', 'b', 'B', 'c', 'C', 'q']);
  });

  it('keeps stopped replies with text; drops error replies, empty stopped replies and the question itself from the pairs', () => {
    const rows = [row('user', 'e'), row('assistant', 'part', 'error'), row('user', 's1'), row('assistant', '', 'stopped'), row('user', 's2'), row('assistant', 'half', 'stopped'), row('user', 'ok'), row('assistant', 'fine')];
    const q = row('user', 'now');
    rows.push(q);
    expect(historyOf(rows, q)).toEqual([
      { role: 'user', content: 's2' }, { role: 'assistant', content: 'half' }, { role: 'user', content: 'ok' }, { role: 'assistant', content: 'fine' }, { role: 'user', content: 'now' },
    ]);
  });

  it('ignores rows after the question (a retried error row) and a lone trailing user row', () => {
    const [u, bad] = [row('user', 'q1'), row('assistant', 'x', 'error')];
    expect(historyOf([u, bad], u)).toEqual([{ role: 'user', content: 'q1' }]);
  });

  it('never cuts a surrogate pair in half', () => {
    const q = row('user', '😀'.repeat(5000));
    const out = historyOf([q], q)[0].content;
    expect(out.length).toBe(8000);
    expect(out.at(-1)!.charCodeAt(0)).toBeGreaterThanOrEqual(0xdc00);
  });
});

describe('chatJobOf', () => {
  it('keeps only what the prompt shows', () => {
    const d = {
      id: 7, url: 'https://secret.example/x', company: 'Acme', title: 'Eng', location: 'Berlin', workMode: 'remote', salary: '$1', techs: ['ts'], status: 'applied', notes: 'n', score: 5,
      parse: { description: 'desc' }, scoreDetail: { score: 8, rationale: 'r', strengths: ['s'], gaps: ['g'], dealbreakersHit: ['d'] },
      companyResearch: { research: { facts: [{ key: 'size', value: '10', sources: ['u'], vsPost: 'confirmed' }] } },
    } as unknown as JobDetail;
    expect(chatJobOf(d)).toEqual({
      company: 'Acme', title: 'Eng', location: 'Berlin', workMode: 'remote', salary: '$1', technologies: ['ts'], description: 'desc',
      facts: [{ key: 'size', value: '10', asOf: null, sources: ['u'] }], score: { score: 8, rationale: 'r', strengths: ['s'], gaps: ['g'] }, notes: 'n', status: 'applied', outsidePay: null,
    });
  });
  it('an unread, unscored, unresearched job still maps', () => {
    const d = { company: null, title: null, location: null, workMode: null, salary: null, techs: [], status: 'initialized', notes: '', parse: null, scoreDetail: null, companyResearch: null } as unknown as JobDetail;
    expect(chatJobOf(d)).toMatchObject({ company: '', title: '', description: null, facts: [], score: null });
  });
});
