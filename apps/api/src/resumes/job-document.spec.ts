import { emptyCareer, type Block, type Career, type Job, type Line, type ResumeDoc, type WordingChange, type WordingDraft } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { buildDocument } from './document';
import { arrange, groupsOf, landingGroup } from './job-document';
import { draftRecord } from './wording-draft';

const rec = (id: string, src: string): Line => ({ id, source: 'resume', status: 'in', src, text: src });
const head = (title: string, employer: string, dates: string) => ({ title, employer, place: '', dates });
const job = (id: string, title: string, employer: string, dates: string, lines: Line[], skills: string[] = []): Job => ({
  id, source: 'resume', status: 'in', onResume: 'yes', heads: { resume: head(title, employer, dates) }, picks: {}, skills, lines,
});
const career: Career = {
  ...emptyCareer(),
  next: 100,
  summary: [rec('s1', 'Builds back ends'), rec('s2', 'Likes small tools'), rec('s3', 'Writes the docs')],
  lists: [rec('b1', 'Careful reviews'), rec('b2', 'Plain writing'), rec('p1', 'Languages: Go'), rec('p2', 'Data: Postgres')],
  jobs: [
    job('j1', 'Developer', 'Northwind Labs', '2019 - 2021', [rec('l1', 'Built the API'), rec('l2', 'Ran the tests'), rec('l3', 'Fixed the queue'), rec('a1', 'Cut the build time'), rec('a2', 'Taught two interns')], ['Go', 'SQL']),
    job('j2', 'Intern', 'Tailspin', '2018', [rec('m1', 'Wrote scripts'), rec('m2', 'Sorted tickets')]),
  ],
  education: [{ id: 'e1', source: 'resume', status: 'in', degree: 'BSc Computing', school: 'State College', year: '2017' }],
};
const upload = [
  'Alex Doe', 'alex@example.com', 'SUMMARY', 'Builds back ends', 'Likes small tools', 'Writes the docs',
  'STRENGTHS', '• Careful reviews', '• Plain writing', 'SKILLS', 'Languages: Go', 'Data: Postgres',
  'EXPERIENCE', 'Developer', 'Northwind Labs • 2019 - 2021', '• Built the API', '• Ran the tests', '• Fixed the queue',
  'Key Accomplishments:', '• Cut the build time', '• Taught two interns', 'Skills: Go, SQL',
  'Intern', 'Tailspin • 2018', '• Wrote scripts', '• Sorted tickets',
  'EDUCATION', '2017 BSc Computing', 'State College',
].join('\n');
const docOf = (c: Career): ResumeDoc => {
  const out = buildDocument({ text: upload, career: c, emphasis: null, person: { fullName: 'Alex Doe', email: 'alex@example.com' }, city: null });
  if (!('doc' in out)) throw new Error(JSON.stringify(out.refused));
  return out.doc;
};
const general = docOf(career);

const idOf = (b: Block) => ('ids' in b && b.ids.length === 1 ? b.ids[0] : undefined);
const idsOf = (d: ResumeDoc) => d.sections.flatMap((s) => s.blocks).flatMap((b) => idOf(b) ?? []);
const allIds = new Set(idsOf(general));
const textOf = (id: string) => general.sections.flatMap((s) => s.blocks).flatMap((b) => (idOf(b) === id && 'text' in b ? [b.text] : []))[0];
const change = (over: Partial<WordingChange> & { id: string }): WordingChange => ({
  lineId: null, job: null, kind: 'reworded', terms: [], plus: [], old: '', ai: '', text: '', reason: '', checked: null, status: 'new', ...over,
});
const on = (lineId: string, over: Partial<WordingChange>) => change({ id: `c-${lineId}`, lineId, old: textOf(lineId), ai: textOf(lineId), text: textOf(lineId), ...over });
const move = (lineId: string, after: string | null) => on(lineId, { kind: 'moved', after });
const out = (lineId: string) => on(lineId, { kind: 'out', ai: '', text: '' });
const added = (id: string, where: string, text: string, after?: string | null) => change({ id, job: where, kind: 'added', ai: text, text, ...(after !== undefined && { after }) });
/** A job resume's document, built as design 3 says. */
const made = (changes: WordingChange[]) => {
  const record = draftRecord(career, { changes } as WordingDraft);
  return { ...arrange(docOf(record.career), changes, record.ids, record.career), ids: record.ids };
};
/** The record lines of the section titled `title`, in print order. */
const under = (d: ResumeDoc, title: string) => idsOf({ v: 1, sections: d.sections.filter((s) => s.title === title) });

describe('groupsOf', () => {
  it('is each unbroken run of record lines: a section, a head, a label, a skills line or an unnamed line ends it', () => {
    expect(groupsOf(general, allIds)).toEqual([['s1', 's2', 's3'], ['b1', 'b2'], ['p1', 'p2'], ['l1', 'l2', 'l3'], ['a1', 'a2'], ['m1', 'm2']]);
    expect(groupsOf(general, new Set([...allIds].filter((id) => id !== 's2')))[1]).toEqual(['s3']);
  });
});

describe('landingGroup', () => {
  it.each([
    ['j1', ['a1', 'a2']],
    ['j2', ['m1', 'm2']],
    ['summary', ['s1', 's2', 's3']],
  ])('is the group the builder puts a new line of %s in', (under, want) => {
    const own = under === 'summary' ? career.summary : career.jobs.find((j) => j.id === under)!.lines;
    expect(landingGroup(general, under, new Set(own.map((l) => l.id)), allIds)).toEqual(want);
    const built = docOf(draftRecord(career, { changes: [added('n', under, 'Kept the wiki')] } as unknown as WordingDraft).career);
    expect(groupsOf(built, new Set([...allIds, 'c100'])).find((g) => g.includes('c100'))).toEqual(expect.arrayContaining(want));
  });
});

describe('arrange', () => {
  it('moves lines in list order, null to the front of its own group, and places an added line after its anchor', () => {
    const { doc } = made([move('a2', null), move('l1', 'l3'), move('l2', 'l1'), added('n1', 'j2', 'Kept the wiki', 'm1'), added('n2', 'summary', 'Ships weekly', null)]);
    expect(under(doc, 'EXPERIENCE')).toEqual(['l3', 'l1', 'l2', 'a2', 'a1', 'm1', 'c100', 'm2']);
    expect(under(doc, 'SUMMARY')).toEqual(['c101', 's1', 's2', 's3']);
  });

  it('leaves a move alone when its anchor is in another group, is the line itself, or the move was taken back', () => {
    for (const c of [move('a1', 'l1'), move('l1', 'm1'), move('l2', 'gone'), move('l2', 'l2'), { ...move('l3', null), status: 'old' as const }])
      expect(made([c]).doc, JSON.stringify([c.lineId, c.after, c.status])).toEqual(general);
  });

  it('a printed line of no place in the record breaks a group, as it does for rebase', () => {
    const c: Career = { ...career, unplaced: [rec('u1', 'Speaks at meetups')] };
    const d = buildDocument({ text: upload.replace('Builds back ends', 'Speaks at meetups\nBuilds back ends'), career: c, emphasis: null, person: { fullName: 'Alex Doe', email: 'alex@example.com' }, city: null });
    if (!('doc' in d)) throw new Error(JSON.stringify(d.refused));
    const got = arrange(d.doc, [move('s2', null)], { 'c-s2': 's2' }, c);
    expect(under(got.doc, 'SUMMARY')).toEqual(['u1', 's2', 's1', 's3']);
  });

  it('records where each left-out line stood: two together, the first of a section and the last', () => {
    // A line whose words the person cleared is left out too, whatever kind its change is.
    const { doc, gaps } = made([out('s1'), out('l2'), on('l3', { text: '' }), out('m2')]);
    const x = doc.sections.findIndex((s) => s.title === 'EXPERIENCE');
    const at = (id: string) => doc.sections[x].blocks.findIndex((b) => idOf(b) === id);
    expect(gaps).toEqual([
      { changeId: 'c-s1', section: 0, index: 0 },
      { changeId: 'c-l2', section: x, index: at('l1') + 1 },
      { changeId: 'c-l3', section: x, index: at('l1') + 1 },
      { changeId: 'c-m2', section: x, index: doc.sections[x].blocks.length },
    ]);
    expect(idsOf(doc)).toEqual(idsOf(general).filter((id) => !['s1', 'l2', 'l3', 'm2'].includes(id)));
  });

  it('a label and a heading go with their last line, and the gap of a heading points at the start of what comes next', () => {
    const { doc, gaps } = made([out('a1'), out('a2'), out('b1'), out('b2')]);
    expect(JSON.stringify(doc)).not.toContain('Key Accomplishments:');
    expect(doc.sections.map((s) => s.title)).toEqual(['SUMMARY', 'SKILLS', 'EXPERIENCE', 'EDUCATION']);
    expect(gaps.slice(0, 2)).toEqual([{ changeId: 'c-b1', section: 1, index: 0 }, { changeId: 'c-b2', section: 1, index: 0 }]);
  });

  it('keeps a heading and a label that had nothing under them before', () => {
    const bare: ResumeDoc = { v: 1, sections: [{ title: 'AWARDS', blocks: [] }, { title: 'NOTES', blocks: [{ kind: 'label', text: 'Talks:', runs: [], ids: [] }] }] };
    expect(arrange(bare, [], {}, career).doc).toEqual(bare);
  });
});

/** J2: whatever the changes, only record lines move, go or come. */
describe('random changes', () => {
  const fixed = (d: ResumeDoc) => JSON.stringify(d.sections.flatMap((s) => s.blocks).filter((b) => 'head' in b || (b.kind !== 'label' && !b.ids.length)));
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

  it('never touch a head, education, the job order or a job skills line, and lose or repeat no line', () => {
    expect(fixed(general)).toContain('Skills: Go, SQL');
    const groups = groupsOf(general, allIds);
    const seen = new Set<string>();
    for (let round = 0; round < 500; round++) {
      const changes: WordingChange[] = [];
      for (const id of allIds) {
        const what = pick(5);
        if (what === 1) changes.push(out(id));
        else if (what === 2) changes.push(move(id, pick(3) ? [...allIds][pick(allIds.size)] : null));
        else if (what === 3) changes.push(on(id, { ai: `${textOf(id)} well`, text: `${textOf(id)} well` }));
      }
      for (let n = pick(3); n > 0; n--) changes.push(added(`n${n}`, ['j1', 'j2', 'summary'][pick(3)], `New line ${n}`, pick(2) ? [...allIds][pick(allIds.size)] : null));
      const { doc, gaps, ids } = made(changes);
      const gone = changes.filter((c) => c.kind === 'out').map((c) => c.lineId!);
      const why = `round ${round}: ${JSON.stringify(changes.map((c) => [c.kind, c.lineId ?? c.job, c.after]))}`;
      expect(fixed(doc), why).toBe(fixed(general));
      expect(idsOf(doc).sort(), why).toEqual([...allIds].filter((id) => !gone.includes(id)).concat(changes.filter((c) => !c.lineId).map((c) => ids[c.id])).sort());
      expect(gaps.map((g) => g.changeId).sort(), why).toEqual(gone.map((id) => `c-${id}`).sort());
      const now = groupsOf(doc, new Set(idsOf(doc)));
      for (const group of groups) {
        const left = group.filter((id) => !gone.includes(id));
        if (left.length) expect(now.some((g) => left.every((id) => g.includes(id))), why).toBe(true);
      }
      if (!JSON.stringify(doc).includes('Key Accomplishments:')) {
        expect(gone, why).toEqual(expect.arrayContaining(['a1', 'a2']));
        seen.add('label gone');
      }
      if (doc.sections.length < general.sections.length) seen.add('section gone');
    }
    expect([...seen].sort()).toEqual(['label gone', 'section gone']);
  });
});
