import type { Block, Gap, ResumeDoc, WordingChange } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { sideRows, type Item, type Row } from './side-rows';

const line = (id: string, text = `line ${id}`): Block => ({ kind: 'bullet', text, runs: [], ids: [id] });
const head = (id: string): Block => ({ kind: 'job', id, head: { title: 'Engineer', employer: id, place: '', dates: '' }, lines: ['a', 'b'] });
const skills: Block = { kind: 'plain', text: 'Skills: A', runs: [], ids: [] };
const GENERAL: ResumeDoc = { v: 1, sections: [
  { title: 'SUMMARY', blocks: [line('s1'), line('s2')] },
  { title: 'EXPERIENCE', blocks: [head('j1'), line('a'), line('b'), line('c'), skills, head('j2'), line('d'), skills] },
  { title: 'MORE', blocks: [line('m')] },
] };
const change = (id: string, o: Partial<WordingChange>): WordingChange => ({ id, lineId: id, job: null, kind: 'reworded', terms: [], plus: [], old: `line ${id}`, ai: 'x', text: 'x', reason: '', checked: null, status: 'new', ...o });
const said = (i: Item | null) => (!i ? null : 'title' in i ? i.title : 'head' in i ? i.head.id : i.line.text);
const rows = (doc: ResumeDoc, changes: WordingChange[] = [], gaps: Gap[] = []) =>
  sideRows({ general: GENERAL, doc, draft: { changes }, gaps, ids: Object.fromEntries(changes.filter((c) => c.status === 'new' || c.lineId).map((c) => [c.id, c.lineId ?? c.id])) });
const both = (r: Row[]) => r.map((x) => [said(x.left) ?? x.stands ?? null, x.out ? 'OUT' : said(x.right)]);
const texts = (d: ResumeDoc) => d.sections.flatMap((s) => [s.title, ...s.blocks.map((b) => ('head' in b ? b.id : b.text))]);
const lefts = (r: Row[]) => r.flatMap((x) => said(x.left) ?? []);
const rights = (r: Row[]) => r.flatMap((x) => said(x.right) ?? []);

describe('sideRows', () => {
  it('two equal documents stand line by line', () => {
    const r = rows(GENERAL);
    expect(both(r).every(([l, x]) => l === x)).toBe(true);
    expect(new Set(r.map((x) => x.key)).size).toBe(r.length);
  });
  it('a moved line: the left keeps it in its place, and says where that is', () => {
    const up: ResumeDoc = { v: 1, sections: [GENERAL.sections[0], { title: 'EXPERIENCE', blocks: [head('j1'), line('c'), line('a'), line('b'), skills, head('j2'), line('d'), skills] }, GENERAL.sections[2]] };
    expect(both(rows(up, [change('c', { kind: 'moved', after: null })])).slice(4, 9)).toEqual([['j1', 'j1'], ['lower', 'line c'], ['line a', 'line a'], ['line b', 'line b'], ['line c', null]]);
    const down: ResumeDoc = { v: 1, sections: [GENERAL.sections[0], { title: 'EXPERIENCE', blocks: [head('j1'), line('b'), line('c'), line('a'), skills, head('j2'), line('d'), skills] }, GENERAL.sections[2]] };
    expect(both(rows(down, [change('a', { kind: 'moved', after: 'c' })])).slice(4, 9)).toEqual([['j1', 'j1'], ['line a', null], ['line b', 'line b'], ['line c', 'line c'], ['higher', 'line a']]);
  });
  it('a left-out line stands beside its place, also when its section went with it', () => {
    const doc: ResumeDoc = { v: 1, sections: [{ title: 'EXPERIENCE', blocks: GENERAL.sections[1].blocks.filter((b) => !('ids' in b) || b.ids[0] !== 'b') }] };
    const r = rows(doc, ['s1', 's2', 'b', 'm'].map((id) => change(id, { kind: 'out', ai: '', text: '' })),
      [{ changeId: 's1', section: 0, index: 0 }, { changeId: 's2', section: 0, index: 0 }, { changeId: 'b', section: 0, index: 2 }, { changeId: 'm', section: 1, index: 0 }]);
    expect(both(r)).toEqual([['SUMMARY', null], ['line s1', 'OUT'], ['line s2', 'OUT'], ['EXPERIENCE', 'EXPERIENCE'], ['j1', 'j1'], ['line a', 'line a'], ['line b', 'OUT'], ['line c', 'line c'],
      ['Skills: A', 'Skills: A'], ['j2', 'j2'], ['line d', 'line d'], ['Skills: A', 'Skills: A'], ['MORE', null], ['line m', 'OUT']]);
  });
  it('an added line has nothing beside it; taken out, it waits at the end of its job', () => {
    const doc: ResumeDoc = { v: 1, sections: [GENERAL.sections[0], { title: 'EXPERIENCE', blocks: [head('j1'), line('a'), line('n', 'new'), ...GENERAL.sections[1].blocks.slice(2)] }, GENERAL.sections[2]] };
    expect(both(rows(doc, [change('n', { lineId: null, job: 'j1', old: '' })]))[6]).toEqual([null, 'new']);
    const gone = (job: string) => both(rows(GENERAL, [change('n', { lineId: null, job, old: '', status: 'old' })]));
    expect(gone('j1').slice(8, 11)).toEqual([['Skills: A', 'Skills: A'], [null, 'OUT'], ['j2', 'j2']]);
    expect(gone('summary').slice(2, 5)).toEqual([['line s2', 'line s2'], [null, 'OUT'], ['EXPERIENCE', 'EXPERIENCE']]);
    expect(gone('j2').slice(11, 14)).toEqual([['Skills: A', 'Skills: A'], [null, 'OUT'], ['MORE', 'MORE']]);
  });
  it('whatever moves, goes and comes, each line stands once on its side, in its order (A8)', () => {
    let seed = 11;
    const rand = (k: number) => (seed = (seed * 48271) % 2147483647) % k;
    for (let round = 0; round < 500; round++) {
      const job = ['a', 'b', 'c'];
      const from = rand(3);
      const [id] = job.splice(from, 1);
      const to = rand(3);
      job.splice(to, 0, id);
      const out = rand(2) ? job.splice(rand(3), 1)[0] : null;
      const changes = [change(id, { kind: 'moved', after: null }), ...(out && out !== id ? [change(out, { kind: 'out', ai: '', text: '' })] : [])];
      if (out === id) changes[0] = change(id, { kind: 'out', ai: '', text: '' });
      const blocks = [head('j1'), ...job.map((x) => line(x)), ...(rand(2) ? [line('n', 'new')] : []), skills, head('j2'), line('d'), skills];
      const doc: ResumeDoc = { v: 1, sections: [GENERAL.sections[0], { title: 'EXPERIENCE', blocks }, GENERAL.sections[2]] };
      const r = rows(doc, changes, out ? [{ changeId: out, section: 1, index: 1 + rand(3) }] : []);
      expect(lefts(r)).toEqual(texts(GENERAL));
      expect(rights(r)).toEqual(texts(doc));
      expect(r.filter((x) => x.out)).toHaveLength(out ? 1 : 0);
      expect(new Set(r.map((x) => x.key)).size).toBe(r.length);
    }
  });
});
