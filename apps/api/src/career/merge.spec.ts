import { emptyCareer, type Career, type CareerCompareCall } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { allItems, allLines, removeLinkedin } from './merge';
import { answer, comparison, edit, first, job, jobAt, line, read, reading, said, shown } from './test-helpers';
import { norm, tokens, type Extract, type Kind } from './text';

const ACME = job('Acme', 'Engineer', '2022 - Present', ['Built the ledger.', 'Ran code reviews.'], ['PHP']);
const INITECH = job('Initech', 'Developer', '2019 - 2022', ['Shipped the portal.']);
const resume = { jobs: [ACME, INITECH], education: [{ degree: 'BSc', school: 'State', year: '2012' }], certifications: [{ name: 'AWS Developer', issuer: 'Amazon', year: '2024' }] };
const linkedin = {
  jobs: [job('Acme', 'Senior Engineer', 'Jan 2022 - Present', ['Built the ledger.', 'Mentored four people.'], ['Rust']), job('Globex', 'Intern', '2018', ['Fixed printers.'])],
  summary: ['I cut load times in half.'],
  education: [{ degree: 'MSc', school: 'City', year: '2014' }],
};
const acmeId = () => jobAt(first(resume), 'Acme').id;
const imported = () => read(first(resume), 'linkedin', linkedin, said({ pairs: [{ new: 'nj1', old: acmeId() }] }));

describe('a first LinkedIn read', () => {
  it('puts nothing into the record without a yes', () => {
    const before = first(resume);
    expect(shown(imported()).career).toEqual(shown(before).career);
  });

  it('keeps every line of a job that is new, also one the AI calls the same', () => {
    const c = first(resume);
    const got = read(c, 'linkedin', linkedin, said({ lines: [{ line: 'nl3', says: 'same', old: line(c, 'Built the ledger.').id, adds: '' }] }));
    expect(jobAt(got, 'Globex').lines.map((l) => l.text)).toEqual(['Fixed printers.']);
  });

  it('asks the AI only about what is left over', () => {
    expect(comparison(emptyCareer(), 'resume', reading(resume))).toBeNull();
    expect(comparison(first(resume), 'resume', reading(resume))).toBeNull();
    const c = first(resume);
    expect(comparison(c, 'linkedin', reading(linkedin))?.new).toEqual({
      jobs: [
        { id: 'nj1', title: 'Senior Engineer', employer: 'Acme', dates: 'Jan 2022 - Present', lines: [{ id: 'nl2', text: 'Mentored four people.' }] },
        { id: 'nj2', title: 'Intern', employer: 'Globex', dates: '2018', lines: [{ id: 'nl3', text: 'Fixed printers.' }] },
      ],
      noJob: [{ id: 'nl4', text: 'I cut load times in half.' }],
      education: [{ id: 'ne1', degree: 'MSc', school: 'City', year: '2014' }],
      certifications: [],
    });
    expect(comparison(c, 'linkedin', reading(linkedin))?.old.jobs[0]).toMatchObject({ employer: 'Acme', lines: [{ text: 'Built the ledger.' }, { text: 'Ran code reviews.' }] });
  });
});

describe('pairing', () => {
  it('keeps two stints that share a year apart, without the AI', () => {
    const stints = { jobs: [job('Acme', 'Engineer', '2011 - Present', ['New.']), job('Acme', 'Engineer', '2009 - 2011', ['Old.'])] };
    const again = read(first(stints), 'resume', stints);
    expect(again.jobs.map((j) => [j.heads.resume?.dates, j.lines.length])).toEqual([['2011 - Present', 1], ['2009 - 2011', 1]]);
  });

  it('pairs the same employer and title on overlapping years only when one of each side fits', () => {
    const one = read(first({ jobs: [ACME] }), 'linkedin', { jobs: [job('ACME.', 'engineer', 'Jan 2023 - Present')] });
    expect(one.jobs).toHaveLength(1);
    const two = first({ jobs: [job('Acme', 'Engineer', '2020 - 2022'), job('Acme', 'Engineer', '2021 - 2023')] });
    expect(read(two, 'linkedin', { jobs: [job('Acme', 'Engineer', '2021 - 2022')] }).jobs).toHaveLength(3);
    const split = [job('Acme', 'Engineer', '2022 - 2023'), job('Acme', 'Engineer', '2024 - Present')];
    expect(read(first({ jobs: [ACME] }), 'linkedin', { jobs: split }).jobs).toHaveLength(3);
  });

  it('keeps a line with its own job when two jobs have the same words', () => {
    const c = first({ jobs: [ACME, { ...INITECH, lines: ['Ran code reviews.'] }] });
    const got = read(c, 'resume', { jobs: [{ ...INITECH, lines: ['Ran code reviews.'] }, { ...ACME, lines: ['Built the ledger.'] }] });
    expect(got.jobs.map((j) => j.lines.map((l) => l.onResume))).toEqual([['yes', 'gone'], ['yes']]);
  });

  it('takes a pair of the AI only between two that are free and of one kind', () => {
    const c = first(resume);
    const got = read(c, 'linkedin', { jobs: [job('Acme Inc', 'SWE', '2022'), job('Acme Corp', 'SWE II', '2022')], education: [{ degree: 'Bachelor', school: 'State U', year: '' }] }, said({
      pairs: [{ new: 'nj1', old: 'c99' }, { new: 'nj1', old: acmeId() }, { new: 'nj2', old: acmeId() }, { new: 'ne1', old: c.education[0].id }, { new: 'nj7', old: jobAt(c, 'Initech').id }, { new: 'nj2', old: 'c99' }],
    }));
    expect(got.jobs.map((j) => j.heads.linkedin?.employer)).toEqual(['Acme Inc', undefined, 'Acme Corp']);
    expect(got.education).toHaveLength(1);
    const exact = read(c, 'linkedin', { jobs: [ACME] }, said({ pairs: [{ new: 'nj1', old: jobAt(c, 'Initech').id }] }));
    expect(jobAt(exact, 'Initech').heads.linkedin).toBeUndefined();
  });
});

describe('a later read', () => {
  /** One of each thing the person decided. */
  function decided() {
    let c = imported();
    c = answer(c, `${jobAt(c, 'Acme').id}:title`, { value: 'Staff Engineer' });
    c = edit(c, { op: 'line', id: line(c, 'Built the ledger.').id, text: 'My ledger.' });
    c = edit(c, { op: 'addLine', job: jobAt(c, 'Initech').id, text: 'My own line.' });
    c = edit(c, { op: 'remove', id: line(c, 'Ran code reviews.').id });
    c = answer(c, jobAt(c, 'Globex').id, 'skip');
    c = answer(c, line(c, 'Mentored four people.').id, 'skip');
    c = edit(c, { op: 'cert', id: c.certifications[0].id, name: 'AWS Developer - Associate', issuer: 'Amazon', year: '2024' });
    return c;
  }
  const state = (c: Career) => ({
    title: jobAt(c, 'Acme').picks.title?.value,
    lines: allLines(c).filter((l) => ['My ledger.', 'My own line.', 'Ran code reviews.', 'Mentored four people.'].includes(l.line.text)).map((l) => `${l.line.text} ${l.line.status}`).sort(),
    globex: jobAt(c, 'Globex').status,
    cert: c.certifications.map((x) => x.name),
  });

  it('keeps every pick, edit, own line, removed and left-out item', () => {
    const c = decided();
    let got = read(c, 'resume', { jobs: [{ ...ACME, lines: ['Built the ledger.'] }] });
    got = read(got, 'linkedin', { jobs: [job('Initech', 'Developer', '2019 - 2022')] });
    got = read(got, 'resume', resume, said({ pairs: [{ new: 'nc1', old: c.certifications[0].id }] }));
    expect(state(got)).toEqual(state(c));
    expect(line(got, 'My ledger.').src).toBe('Built the ledger.');
  });

  it('brings in what was left out once the resume holds it, and nothing that was removed', () => {
    const c = decided();
    const got = read(c, 'resume', { jobs: [{ ...ACME, lines: ['Built the ledger.', 'Ran code reviews.', 'Mentored four people.'] }, linkedin.jobs[1]] });
    expect(jobAt(got, 'Globex').status).toBe('in');
    expect(line(got, 'Mentored four people.').status).toBe('in');
    expect(line(got, 'Ran code reviews.').status).toBe('removed');
    // The job's other line was never answered on its own: now it is on the resume.
    expect(line(got, 'Fixed printers.').status).toBe('in');
  });

  it('takes a reworded resume line within its job, marks what is new or gone, and says a new resume was read', () => {
    const c = edit(first(resume), { op: 'addLine', job: acmeId(), text: 'Own words.' });
    expect(c.news).toBeNull();
    const old = (text: string) => ({ says: 'same' as const, old: line(c, text).id, adds: '' });
    const got = read(c, 'resume', { jobs: [{ ...ACME, lines: ['Built the payments ledger.', 'Portal, shipped.', 'Reworded own.'] }, { ...INITECH, lines: [] }], summary: ['New summary.'] },
      said({ lines: [{ line: 'nl1', ...old('Built the ledger.') }, { line: 'nl2', ...old('Shipped the portal.') }, { line: 'nl3', ...old('Own words.') }] }), 7);
    expect(line(got, 'Own words.')).toMatchObject({ src: 'Reworded own.', onResume: 'new' });
    expect(line(got, 'Built the payments ledger.')).toMatchObject({ id: line(c, 'Built the ledger.').id, onResume: 'yes' });
    // The AI named a line of another job: it is a new line here, and the old one is gone.
    expect(line(got, 'Portal, shipped.')).toMatchObject({ onResume: 'new' });
    expect(line(got, 'Shipped the portal.').onResume).toBe('gone');
    expect(got.education[0].onResume).toBe('gone');
    expect(got.news).toBe(7);
  });

  it('asks once about a LinkedIn line the record already says, until LinkedIn words it otherwise', () => {
    const at = (text: string) => ({ jobs: [job('Acme', 'Engineer', '2022 - Present', [text])] });
    const same = said({ lines: [{ line: 'nl1', says: 'same', old: line(first(resume), 'Built the ledger.').id, adds: '' }] });
    const once = read(first(resume), 'linkedin', at('Made the ledger.'), same);
    expect(comparison(once, 'linkedin', reading(at('Made the ledger.')))).toBeNull();
    const twice = read(once, 'linkedin', at('Made the ledger.'));
    expect(twice).toEqual(once);
    expect(comparison(twice, 'linkedin', reading(at('Made the ledger in Rust.')))?.new.jobs[0].lines).toHaveLength(1);
  });

  it('judges the same words under another job on their own', () => {
    const c = first(resume);
    const once = read(c, 'linkedin', { jobs: [job('Acme', 'Engineer', '2022 - Present', ['Made it.'])] }, said({ lines: [{ line: 'nl1', says: 'same', old: line(c, 'Built the ledger.').id, adds: '' }] }));
    const other = { jobs: [job('Initech', 'Developer', '2019 - 2022', ['Made it.'])] };
    expect(comparison(once, 'linkedin', reading(other))?.new.jobs[0].lines).toHaveLength(1);
    expect(jobAt(read(once, 'linkedin', other), 'Initech').lines.map((l) => l.text)).toContain('Made it.');
  });

  it('asks a LinkedIn line that said the same as an unanswered one, once that one is gone', () => {
    const at = (...lines: string[]) => ({ jobs: [job('Acme', 'Engineer', '2022 - Present', lines)] });
    const one = read(first(resume), 'linkedin', at('Ran the desk.'));
    const same = (n: string) => said({ lines: [{ line: n, says: 'same', old: line(one, 'Ran the desk.').id, adds: '' }] });
    const two = read(one, 'linkedin', at('Ran the desk.', 'Desk was run.'), same('nl2'));
    expect(comparison(two, 'linkedin', reading(at('Desk was run.')))?.new.jobs[0].lines).toHaveLength(1);
    expect(shown(read(two, 'linkedin', at('Desk was run.'), same('nl1'))).questions.map((q) => q.text)).toContain('Desk was run.');
  });

  it('keeps a skill the AI left out only while the job\'s own lines say it, once, in the newest spelling', () => {
    const at = (words: string, ...skills: string[]) => ({ jobs: [{ ...ACME, skills, words: tokens(words) }], words: norm(`${words} Go`) });
    const got = read(read(emptyCareer(), 'resume', at('PHP Go NodeJS', 'PHP', 'Go', 'NodeJS')), 'resume', at('PHP NodeJS Node.js', 'Node.js'));
    // Go is elsewhere in the text, under another job by now.
    expect(jobAt(got, 'Acme').skills).toEqual(['PHP', 'Node.js']);
  });

  it('keeps the skill of a LinkedIn line the person added when the resume brings the job', () => {
    const c = read(emptyCareer(), 'linkedin', { jobs: [{ ...job('Acme', 'Engineer', '2020 - Present', ['Ran the Kafka cluster.']), skills: ['Kafka'] }] });
    for (const x of [c.jobs[0], ...c.jobs[0].lines]) x.status = 'in';
    const got = read(c, 'resume', { jobs: [job('Acme', 'Engineer', '2020 - Present', ['Built it.'])] });
    expect(jobAt(got, 'Acme').skills).toEqual(['Kafka']);
  });

  it('leaves a placed line where the person put it', () => {
    const c = first({ ...resume, unplaced: ['Known for calm on-call.'] });
    const placed = edit(c, { op: 'place', id: line(c, 'Known for calm on-call.').id, to: jobAt(c, 'Acme').id });
    const got = read(placed, 'resume', { ...resume, unplaced: ['Known for calm on-call.'] });
    expect(allItems(got)).toHaveLength(allItems(placed).length);
    expect(jobAt(got, 'Acme').lines.at(-1)).toMatchObject({ text: 'Known for calm on-call.', onResume: 'yes' });
  });

  it('leaves a certification the person added as they wrote it', () => {
    const mine = edit(first(resume), { op: 'cert', id: null, name: 'CKA', issuer: 'Me', year: '2020' });
    const got = read(mine, 'resume', { ...resume, certifications: [...resume.certifications, { name: 'CKA', issuer: 'CNCF', year: '2023' }] });
    expect(got.certifications.map((x) => [x.name, x.issuer, x.year])).toEqual([['AWS Developer', 'Amazon', '2024'], ['CKA', 'Me', '2020']]);
  });

  it('moves a line with the title the new resume puts it under', () => {
    const c = first({ jobs: [job('Acme', 'Engineer', '2020 - Present', ['Built it.', 'Led it.'])] });
    const got = read(c, 'resume', { jobs: [job('Acme', 'Lead', '2022 - Present', ['Led it.']), job('Acme', 'Engineer', '2020 - 2022', ['Built it.'])] });
    expect(got.jobs.map((j) => [j.heads.resume?.title, j.lines.map((l) => l.text)])).toEqual([['Engineer', ['Built it.']], ['Lead', ['Led it.']]]);
    expect(line(got, 'Led it.').id).toBe(line(c, 'Led it.').id);
  });

  it('shows news only for a read that brought something new or gone', () => {
    expect(read(first(resume), 'resume', resume, null, 7).news).toBeNull();
    expect(read(first(resume), 'resume', { ...resume, summary: ['New summary.'] }, null, 7).news).toBe(7);
    const fewer = { ...resume, jobs: [ACME] };
    const once = read(first(resume), 'resume', fewer, null, 7);
    expect(once.news).toBe(7);
    expect(read(once, 'resume', fewer, null, 8).news).toBeNull();
    const removed = edit(first(resume), { op: 'remove', id: line(first(resume), 'Ran code reviews.').id });
    expect(read(removed, 'resume', { ...resume, jobs: [{ ...ACME, lines: ['Built the ledger.'] }, INITECH] }, null, 7).news).toBeNull();
  });

  describe('of LinkedIn', () => {
    const again = (c: Career, lines: string[], reply: CareerCompareCall | null = null) => read(c, 'linkedin', { ...linkedin, jobs: [{ ...linkedin.jobs[0], lines }, linkedin.jobs[1]] }, reply);
    const is = (says: 'same' | 'more', c: Career, text: string, adds = '') => said({ pairs: [{ new: 'nj1', old: jobAt(c, 'Acme').id }], lines: [{ line: 'nl2', says, old: line(c, text).id, adds }] });

    it('adds nothing for a line that says the same, and asks with what one adds', () => {
      const c = first(resume);
      const same = again(c, ['Built the ledger.', 'The ledger was built.'], is('same', c, 'Built the ledger.'));
      expect(allLines(same).map((l) => l.line.text)).not.toContain('The ledger was built.');
      const more = again(c, ['Built the ledger.', 'Built the ledger in Rust.'], is('more', c, 'Built the ledger.', 'in Rust'));
      expect(line(more, 'Built the ledger in Rust.')).toMatchObject({ status: 'ask', adds: 'in Rust' });
      const invented = again(c, ['Built the ledger.', 'Built the ledger in Rust.'], is('more', c, 'Built the ledger.', 'in Go'));
      expect(line(invented, 'Built the ledger in Rust.').adds).toBe('');
    });

    it('gives an unanswered line its new words and keeps its id', () => {
      const c = imported();
      const got = again(c, ['Built the ledger.', 'Mentored five people.'], is('more', c, 'Mentored four people.', 'five'));
      expect(line(got, 'Mentored five people.')).toMatchObject({ id: line(c, 'Mentored four people.').id, status: 'ask', adds: 'five' });
    });

    it('drops an unanswered item only when its words are gone, never an answered one or a job holding the person\'s line', () => {
      let c = imported();
      c = answer(c, jobAt(c, 'Globex').id, 'add');
      c = edit(c, { op: 'addLine', job: jobAt(c, 'Globex').id, text: 'Mine.' });
      const mine = answer(c, jobAt(c, 'Globex').id, 'skip');
      const emptied = read(mine, 'linkedin', { jobs: [job('Hooli', 'Intern', '2010')] });
      expect(allItems(emptied).map((x) => ('text' in x ? x.text : 'school' in x ? x.school : '')).filter(Boolean).sort())
        .toEqual(['Built the ledger.', 'Mine.', 'Ran code reviews.', 'Shipped the portal.', 'State']);
      expect(jobAt(emptied, 'Globex').status).toBe('out');
      // Undone to unanswered, with the person's line still in it: the job stays.
      const undone = { ...mine, jobs: mine.jobs.map((j) => (j.heads.linkedin?.employer === 'Globex' ? { ...j, status: 'ask' as const } : j)) };
      expect(jobAt(read(undone, 'linkedin', { jobs: [] }), 'Globex').lines.map((l) => l.text)).toEqual(['Mine.']);
      // Words still there, though this read pairs nothing: the item stays.
      const kept = read(imported(), 'linkedin', { ...linkedin, jobs: [], summary: [], education: [], words: reading(linkedin).words });
      expect(allItems(kept)).toHaveLength(allItems(imported()).length);
    });

    it('brings a line a later read adds to an unanswered job in with its yes', () => {
      const c = imported();
      const later = read(c, 'linkedin', { ...linkedin, jobs: [linkedin.jobs[0], { ...linkedin.jobs[1], lines: ['Fixed printers.', 'Ran cables.'] }] });
      const yes = answer(later, jobAt(later, 'Globex').id, 'add');
      expect(line(yes, 'Ran cables.').status).toBe('in');
      expect(shown(yes).questions.map((q) => q.text)).not.toContain('Ran cables.');
    });

    it('keeps an unanswered certification whose name is still in the text', () => {
      const c = read(first(resume), 'linkedin', { certifications: [{ name: 'CKA', issuer: '', year: '' }] });
      expect(read(c, 'linkedin', { words: 'cka' }).certifications.map((x) => x.name)).toContain('CKA');
    });

    it('takes the unanswered out when LinkedIn is removed, with its heads where the resume has one', () => {
      let c = imported();
      c = answer(c, jobAt(c, 'Globex').id, 'add');
      const got = removeLinkedin(c);
      expect(jobAt(got, 'Acme').heads).toEqual({ resume: ACME.head });
      expect(jobAt(got, 'Globex').heads.linkedin?.title).toBe('Intern');
      expect(allLines(got).map((l) => l.line.text)).toEqual(['Built the ledger.', 'Ran code reviews.', 'Shipped the portal.', 'Fixed printers.']);
      expect(got.education).toHaveLength(1);
      expect(removeLinkedin({ ...c, known: ['|x'] }).known).toEqual([]);
    });
  });
});

describe('any four reads with edits between them', () => {
  let seed = 0;
  const n = (k: number) => (seed = (seed * 48271) % 2147483647) % k;
  const chance = (percent: number) => n(100) < percent;
  const any = <T>(xs: T[]) => xs[n(xs.length)] as T | undefined;

  function source(kind: Kind): Extract {
    const jobs = ['Acme', 'Initech', 'Globex'].flatMap((employer, e) => [2012, 2016].filter(() => chance(60)).map((year) =>
      job(employer, kind === 'linkedin' && chance(30) ? 'Senior Engineer' : 'Engineer', `${year} - ${year + 4}`, [0, 1, 2].filter(() => chance(60)).map((k) => `line ${e} ${year} ${k} v${chance(30) ? 1 : 0}`))));
    return reading({ jobs, summary: chance(40) ? [`summary v${n(2)}`] : [], certifications: chance(40) ? [{ name: `Cert ${n(2)}`, issuer: '', year: '' }] : [] });
  }
  /** An AI that answers anything, ids that fit and ids that do not. */
  function guess(c: Career, fresh: Extract): CareerCompareCall {
    const ids = [...allItems(c).map((x) => x.id), 'c999'];
    const lines = fresh.jobs.reduce((sum, j) => sum + j.lines.length, fresh.summary.length);
    return said({
      pairs: fresh.jobs.flatMap((_, i) => (chance(30) ? [{ new: `nj${i + 1}`, old: any(ids) as string }] : [])),
      lines: Array.from({ length: lines }, (_, i) => ({ line: `nl${i + 1}`, says: any(['same', 'more', 'new'] as const) as 'same', old: any(ids) ?? null, adds: '' })),
    });
  }
  function meddle(c: Career): Career {
    for (let k = 0; k < 6; k++) {
      const open = any(shown(c).questions.filter((q) => q.open));
      const on = any(allLines(c).filter((l) => l.line.status === 'in' && !c.jobs.some((j) => j.id === l.box && j.status !== 'in')))?.line;
      const at = any(c.jobs.filter((j) => j.status === 'in'))?.id;
      const what = n(5);
      if (what === 0 && open) c = answer(c, open.id, any(open.options.map((o) => o.choice)) as 'add');
      if (what === 1 && on) c = edit(c, { op: 'line', id: on.id, text: `edited ${on.id}` });
      if (what === 2 && at) c = edit(c, { op: 'addLine', job: at, text: `own ${k}` });
      if (what === 3) {
        const x = any(allItems(c).filter((x) => x.status === 'in'));
        if (x) c = edit(c, { op: 'remove', id: x.id });
      }
      if (what === 4 && at) c = edit(c, { op: 'job', id: at, set: { title: `Mine ${k}` } });
    }
    return c;
  }
  const byId = (c: Career) => new Map(allItems(c).map((x) => [x.id, x]));
  const inRecord = (c: Career) => (shown(c).career?.jobs.flatMap((j) => [j.id, ...j.lines.map((l) => `${l.id} ${l.text}`)]) ?? []);

  it('lose no decision, reuse no id, let LinkedIn add nothing, and a resume read twice asks nothing', () => {
    for (let run = 1; run <= 150; run++) {
      seed = run * 7919;
      let c = emptyCareer();
      for (const kind of ['resume', 'linkedin', 'resume', 'linkedin'] as const) {
        c = meddle(c);
        const fresh = source(kind);
        const after = read(c, kind, fresh, guess(c, fresh));
        const why = `seed ${run} ${kind}`;
        const now = byId(after);
        expect(new Set(now.keys()).size, why).toBe(allItems(after).length);
        expect(after.next, why).toBeGreaterThanOrEqual(c.next);
        for (const x of allItems(c)) {
          const y = now.get(x.id);
          const decided = x.source === 'you' || x.status === 'removed' || x.status === 'out' || ('src' in x && x.text !== x.src);
          if (decided) expect(y, `${why}: ${x.id} lost`).toBeDefined();
          if (x.status === 'removed') expect(y?.status, why).toBe('removed');
          if ('src' in x && x.text !== x.src) expect((y as typeof x).text, why).toBe(x.text);
        }
        for (const j of c.jobs) if (Object.keys(j.picks).length) expect(after.jobs.find((a) => a.id === j.id)?.picks, why).toEqual(j.picks);
        if (kind === 'linkedin') for (const x of inRecord(after)) expect(inRecord(c), why).toContain(x);
        else expect(comparison(after, 'resume', fresh), why).toBeNull();
        c = after;
      }
    }
  }, 20_000); // all computing: 2.0 to 4.1 s on GitHub's machines, against the 5 s every test gets
});

describe('off lines (backlog 248)', () => {
  /** The record with a line the person added for one job, in their own words. */
  const withOff = () => {
    const c = edit(first(resume), { op: 'addLine', job: acmeId(), text: 'Led the on-call rota' });
    line(c, 'Led the on-call rota').off = true;
    return c;
  };
  const stored = (c: Career, id: string) => allLines(c).find((l) => l.line.id === id)!.line;

  it('a new resume read keeps one it lacks, and one it has takes the file words and prints again', () => {
    const c = withOff();
    const { id } = line(c, 'Led the on-call rota');
    expect(stored(read(c, 'resume', resume), id)).toMatchObject({ off: true, text: 'Led the on-call rota' });
    const found = read(c, 'resume', { ...resume, jobs: [job('Acme', 'Engineer', '2022 - Present', [...ACME.lines, 'Led the on-call rota.'], ['PHP']), INITECH] });
    expect(stored(found, id)).toMatchObject({ text: 'Led the on-call rota.', src: 'Led the on-call rota.' });
    expect(stored(found, id)).not.toHaveProperty('off');
  });

  it('a new resume that still says the old words of a changed one keeps the person\'s, and prints it again', () => {
    const c = withOff();
    const { id } = line(c, 'Led the on-call rota');
    const changed = edit(c, { op: 'line', id, text: 'Led the on-call rota of 8' });
    const got = read(changed, 'resume', { ...resume, jobs: [job('Acme', 'Engineer', '2022 - Present', [...ACME.lines, 'Led the on-call rota.'], ['PHP']), INITECH] });
    expect(stored(got, id)).toMatchObject({ text: 'Led the on-call rota of 8', src: 'Led the on-call rota.' });
    expect(stored(got, id)).not.toHaveProperty('off');
  });

  it('a new resume that says one the person edited finds it, and adds no second line', () => {
    const c = withOff();
    const { id } = line(c, 'Led the on-call rota');
    const reworded = edit(c, { op: 'line', id, text: 'Ran the on-call rota' });
    const says = { ...resume, jobs: [job('Acme', 'Engineer', '2022 - Present', [...ACME.lines, 'Ran the on-call rota'], ['PHP']), INITECH] };
    const got = read(reworded, 'resume', says);
    expect(stored(got, id)).toMatchObject({ text: 'Ran the on-call rota', src: 'Ran the on-call rota' });
    expect(stored(got, id)).not.toHaveProperty('off');
    expect(allLines(got)).toHaveLength(allLines(reworded).length);
    // A line that is on the general resume is still matched by the source's words alone.
    delete stored(reworded, id).off;
    expect(allLines(read(reworded, 'resume', says))).toHaveLength(allLines(reworded).length + 1);
  });

  it('a LinkedIn read leaves one off, also when LinkedIn says it too', () => {
    const c = withOff();
    const { id } = line(c, 'Led the on-call rota');
    const got = read(c, 'linkedin', { jobs: [job('Acme', 'Engineer', '2022 - Present', ['Led the on-call rota'])] }, said({ pairs: [{ new: 'nj1', old: acmeId() }] }));
    expect(stored(got, id)).toMatchObject({ off: true });
  });
});
