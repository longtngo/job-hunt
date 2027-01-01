import type { Career } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { answer, edit, first, job, jobAt, line, read, said, shown } from './test-helpers';
import { removeLinkedin } from './merge';
import { view } from './view';

const at = (iso: string) => new Date(`${iso}T12:00:00`).getTime();
const asked = (c: Career, more: Partial<Parameters<typeof view>[1]> = {}) =>
  view(c, { resumeAt: 2, linkedinAt: 1, resumeText: 'Built with PHP, Redux, NodeJS and Google Cloud.', ...more }).questions.map((q) => ({ ...q, rec: `${q.recommended}: ${q.why}` }));
const both = (resume: [string, string], linkedin: [string, string]) =>
  read(first({ jobs: [job('Acme', ...resume)] }), 'linkedin', { jobs: [job('Acme', ...linkedin)] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));

describe('a difference in a field', () => {
  it.each<[string, [string, string], [string, string], number, string[]]>([
    ['the newer resume', ['Engineer', '2020'], ['Developer', '2020'], 1, ['resume: Your resume is newer.']],
    ['the newer LinkedIn', ['Engineer', '2020'], ['Developer', '2020'], 3, ['linkedin: LinkedIn is newer.']],
    ['months LinkedIn adds', ['Engineer', '2011 - 2012'], ['Engineer', 'Aug 2011 - Jun 2012'], 1, ['linkedin: Same years, and it adds the months.']],
    ['months the resume adds', ['Engineer', 'Aug 2011 - 2012'], ['Engineer', '2011 - 2012'], 3, ['resume: Same years, and it adds the months.']],
    ['other years', ['Engineer', '2011 - 2012'], ['Engineer', 'Aug 2010 - Jun 2012'], 1, ['resume: Your resume is newer.']],
    ['no resume value', ['Engineer', ''], ['Engineer', '2020'], 1, ['linkedin: Your resume gives none.']],
    ['no LinkedIn value', ['Engineer', '2020'], ['Engineer', ''], 1, []],
    ['a spelling', ['Front-end Engineer', '2020'], ['Frontend engineer', '2020'], 1, []],
  ])('%s', (_name, resume, linkedin, linkedinAt, want) => {
    expect(asked(both(resume, linkedin), { linkedinAt }).map((q) => q.rec)).toEqual(want);
  });

  it('is asked again only when a source says something else, with the picked value recommended', () => {
    const c = answer(both(['Engineer', '2020'], ['Developer', '2020']), 'c1:title', 'linkedin', at('2026-12-30'));
    expect(asked(c)).toMatchObject([{ open: false, picked: 'linkedin', value: 'Developer' }]);
    const changed = read(c, 'resume', { jobs: [job('Acme', 'Lead', '2020')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    expect(asked(changed)).toMatchObject([{ open: true, rec: 'linkedin: You settled this on Dec 30.', options: [{ choice: 'resume', value: 'Lead' }, { choice: 'linkedin', value: 'Developer' }] }]);
    const typed = read(answer(c, 'c1:title', { value: 'Staff' }, at('2026-12-30')), 'linkedin', { jobs: [job('Acme', 'Principal', '2020')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    expect(asked(typed)).toMatchObject([{ open: true, picked: 'you', recommended: 'mine', options: [{ value: 'Engineer' }, { value: 'Principal' }, { choice: 'mine', value: 'Staff' }] }]);
    const agreed = read(answer(c, 'c1:title', { value: 'Staff' }), 'linkedin', { jobs: [job('Acme', 'Staff', '2020')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    expect(asked(agreed)).toMatchObject([{ open: false }]);
  });
});

describe('a pick whose source is gone or says otherwise', () => {
  it('shows as the person\'s own, on no other option', () => {
    const c = removeLinkedin(answer(both(['Engineer', '2020'], ['Developer', '2020']), 'c1:title', 'linkedin'));
    expect(asked(c)).toMatchObject([{ picked: 'you', recommended: 'mine', value: 'Developer' }]);
  });

  it('is not asked about when LinkedIn now gives nothing', () => {
    const c = answer(both(['Engineer', '2020'], ['Engineer', '2021']), 'c1:dates', 'resume');
    const later = read(c, 'linkedin', { jobs: [job('Acme', 'Engineer', '')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    expect(asked(later)).toMatchObject([{ open: false }]);
  });
});

describe('a thing only on LinkedIn', () => {
  const RESUME = { jobs: [job('Acme', 'Engineer', '2022 - Present', ['Built it.', 'Old.'])] };
  const c = read(first(RESUME), 'linkedin', {
    jobs: [
      job('Acme', 'Engineer', '2022 - Present', ['Built it in Rust.', 'Mentored.']),
      job('Globex', 'Intern', '2018 - 2019', ['Fixed printers.'], ['PHP', 'Google Cloud', 'Redux.js', 'Node.js', 'Agile', 'Go']),
      job('Hooli', 'Intern', '2021', [], ['PHP']),
    ],
    summary: ['Cut load times 50%.'],
    education: [{ degree: 'MSc', school: 'City', year: '2014' }],
    certifications: [{ name: 'CKA', issuer: '', year: '2023' }],
  }, said({ lines: [{ line: 'nl1', says: 'more', old: 'c2', adds: 'in Rust' }] }));

  it('is asked with its reason, and only a claim with no job is left out by default', () => {
    expect(asked(c).map((q) => [q.kind, q.text ?? q.job?.employer, q.rec])).toEqual([
      ['job', 'Globex', 'add: It names Agile, which your resume does not.'],
      ['job', 'Hooli', 'add: Being here does not put it on a resume.'],
      ['line', 'Built it in Rust.', 'add: New here: "in Rust"'],
      ['line', 'Mentored.', 'add: Your resume does not say this.'],
      ['line', 'Cut load times 50%.', 'skip: A claim with no job named. Add it only if true.'],
      ['education', 'MSc, City, 2014', 'add: Your resume does not list it.'],
      ['certification', 'CKA, 2023', 'add: Your resume does not list it.'],
    ]);
    expect(asked(c)[0].detail).toEqual({ title: 'Intern', employer: 'Globex', dates: '2018 - 2019', place: '', lines: ['Fixed printers.'] });
  });

  it('stays listed once answered, without the job\'s own lines and picks beside it', () => {
    let done = answer(c, jobAt(c, 'Globex').id, 'add');
    done = answer(done, line(done, 'Mentored.').id, 'skip');
    expect(asked(done).filter((q) => !q.open).map((q) => [q.kind, q.picked, q.value])).toEqual([
      ['job', 'add', 'Intern, 2018 - 2019'],
      ['line', 'skip', 'Mentored.'],
    ]);
    // On the resume now: no longer a thing to have answered.
    const later = read(done, 'resume', { jobs: [...RESUME.jobs, job('Globex', 'Intern', '2018 - 2019')] });
    expect(asked(later).filter((q) => q.kind === 'job').map((q) => q.job?.employer)).toEqual(['Hooli']);
    // A line that came with a job the resume has since taken on is asked, and answered, on its own.
    const taken = read(c, 'resume', { jobs: [...RESUME.jobs, job('Globex', 'Intern', '2018 - 2019')] });
    const printers = line(taken, 'Fixed printers.').id;
    expect(asked(answer(taken, printers, 'skip')).find((q) => q.id === printers)).toMatchObject({ open: false, picked: 'skip' });
  });

  it('shows the record newest first, with only what is in it, and counts what a new resume changed', () => {
    let done = answer(c, jobAt(c, 'Hooli').id, 'add');
    done = answer(done, jobAt(c, 'Globex').id, 'add');
    expect(shown(done).career?.jobs.map((j) => j.employer)).toEqual(['Acme', 'Hooli', 'Globex']);
    done = edit(done, { op: 'remove', id: line(done, 'Old.').id });
    expect(shown(done).career?.summary).toEqual([]);
    const later = read(done, 'resume', { jobs: [job('Acme', 'Engineer', '2022 - Present', ['Led it.'])] }, null, 9);
    expect(shown(later)).toMatchObject({ added: 1, gone: 1, news: 9 });
  });
});

describe('off lines (backlog 248)', () => {
  it('says which lines are not on the general resume', () => {
    const c = first({ summary: ['Builds tools.', 'Writes docs.'] });
    c.summary[1].off = true;
    expect(shown(c).career?.summary.map((l) => l.off)).toEqual([undefined, true]);
  });
});
