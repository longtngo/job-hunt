import { CareerEdit, type Career } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { applyEdit } from './edit';
import { allItems, removeLinkedin } from './merge';
import { answer, edit, first, job, jobAt, line, read, said, shown } from './test-helpers';

const c = read(
  first({ jobs: [job('Acme', 'Engineer', '2022 - Present', ['Built it.'])], certifications: [{ name: 'CKA', issuer: '', year: '' }], unplaced: ['Calm on-call.'] }),
  'linkedin',
  { jobs: [job('Acme', 'Developer', '2022 - Present'), job('Globex', 'Intern', '2018', ['Fixed printers.', 'Wrote docs.'])] },
  said({ pairs: [{ new: 'nj1', old: 'c1' }] }),
);
const globex = jobAt(c, 'Globex').id;
/** The edit and its Undo, sent back as the browser would. */
const undone = (from: Career, e: CareerEdit) => {
  const done = applyEdit(from, e, 5);
  return { done, undo: (now: Career = done.career) => applyEdit(now, CareerEdit.parse(JSON.parse(JSON.stringify({ op: 'undo', patches: done.undo }))), 6) };
};
/** The record an Undo leaves: an added item stays, removed, with its id used. */
const visible = (x: Career) => ({ ...shown(x), ids: allItems(x).filter((i) => i.status !== 'removed').map((i) => `${i.id} ${i.status}`) });

describe('an edit and its Undo', () => {
  it.each<[string, CareerEdit]>([
    ['a yes to a job', { op: 'answer', answers: { [globex]: 'add' } }],
    ['a field picked', { op: 'answer', answers: { 'c1:title': 'linkedin' } }],
    ['a job form', { op: 'job', id: 'c1', set: { dates: 'jan 2022 – now', place: 'Berlin' } }],
    ['a line changed', { op: 'line', id: line(c, 'Built it.').id, text: 'Rebuilt it.' }],
    ['a line added', { op: 'addLine', job: 'c1', text: 'Own.' }],
    ['a summary line added', { op: 'addLine', job: 'summary', text: 'Own.' }],
    ['a removal', { op: 'remove', id: c.certifications[0].id }],
    ['a certification added', { op: 'cert', id: null, name: 'AWS', issuer: '', year: '2024' }],
    ['a certification changed', { op: 'cert', id: c.certifications[0].id, name: 'CKAD', issuer: 'CNCF', year: '2023' }],
    ['a line placed', { op: 'place', id: line(c, 'Calm on-call.').id, to: 'c1' }],
    ['a line left out', { op: 'place', id: line(c, 'Calm on-call.').id, to: 'out' }],
  ])('%s', (_name, e) => {
    const { done, undo } = undone(c, e);
    expect(visible(done.career)).not.toEqual(visible(c));
    const back = undo();
    expect(back.undone).toBe(done.undo.length);
    expect(visible(back.career)).toEqual(visible(c));
    expect(back.career.next).toBe(done.career.next);
  });

  it('takes back only its own action, and only what has not changed since', () => {
    const picked = undone(c, { op: 'answer', answers: { 'c1:title': 'linkedin', [globex]: 'add' } });
    const after = answer(picked.done.career, 'c1:title', { value: 'Mine' });
    const back = picked.undo(after);
    expect(back.undone).toBe(picked.done.undo.length - 1);
    expect(jobAt(back.career, 'Acme').picks.title?.value).toBe('Mine');
    expect(jobAt(back.career, 'Globex').status).toBe('ask');
    expect(picked.undo(back.career).undone).toBe(0);
  });

  it('refuses an Undo that would leave no record', () => {
    const { done } = undone(c, { op: 'line', id: line(c, 'Built it.').id, text: 'New.' });
    const [{ was, ...patch }] = done.undo as Extract<(typeof done.undo)[number], { kind: 'item' }>[];
    expect(() => applyEdit(done.career, { op: 'undo', patches: [{ ...patch, was: { ...was, text: undefined } }] }, 6)).toThrow();
  });
});

describe('answers', () => {
  it('a yes to a job brings its lines and remembers its title and dates; a no gives the lines back', () => {
    const yes = answer(c, globex, 'add', 3);
    expect(jobAt(yes, 'Globex')).toMatchObject({ status: 'in', lines: [{ status: 'in' }, { status: 'in' }] });
    expect(jobAt(yes, 'Globex').picks).toEqual({
      title: { by: 'linkedin', value: 'Intern', at: 3, saw: { linkedin: 'Intern' } },
      dates: { by: 'linkedin', value: '2018', at: 3, saw: { linkedin: '2018' } },
    });
    const no = answer(yes, globex, 'skip');
    expect(jobAt(no, 'Globex')).toMatchObject({ status: 'out', lines: [{ status: 'ask' }, { status: 'ask' }] });
    // The person's words in a line are not given back to LinkedIn, and a pick made by hand stays.
    const worked = edit(edit(yes, { op: 'line', id: line(yes, 'Wrote docs.').id, text: 'Mine.' }), { op: 'job', id: globex, set: { title: 'Trainee' } });
    const again = answer(answer(worked, globex, 'skip'), globex, 'add');
    expect(jobAt(again, 'Globex').picks.title?.value).toBe('Trainee');
    expect(line(answer(worked, globex, 'skip'), 'Mine.').status).toBe('in');
  });

  it('a no to a job leaves the person\'s own line in it', () => {
    const own = edit(answer(c, globex, 'add'), { op: 'addLine', job: globex, text: 'Own.' });
    expect(line(answer(own, globex, 'skip'), 'Own.').status).toBe('in');
  });

  it('still knows what a source said when it is picked again without it', () => {
    const picked = answer(c, 'c1:title', 'resume');
    const without = answer(removeLinkedin(picked), 'c1:title', 'mine');
    const back = read(without, 'linkedin', { jobs: [job('Acme', 'Developer', '2022 - Present')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    expect(shown(back).questions.find((q) => q.id === 'c1:title')?.open).toBe(false);
  });

  it('keeping the picked value stores what both say now', () => {
    const picked = answer(c, 'c1:title', { value: 'Mine' });
    const changed = read(picked, 'resume', { jobs: [job('Acme', 'Lead', '2022 - Present')] }, said({ pairs: [{ new: 'nj1', old: 'c1' }] }));
    const kept = answer(changed, 'c1:title', 'mine');
    expect(jobAt(kept, 'Acme').picks.title).toMatchObject({ by: 'you', value: 'Mine', saw: { resume: 'Lead', linkedin: 'Developer' } });
    expect(shown(kept).questions.find((q) => q.id === 'c1:title')?.open).toBe(false);
  });

  it('applies none of a batch when one id is gone', () => {
    expect(() => applyEdit(c, { op: 'answer', answers: { [globex]: 'add', c99: 'add' } }, 1)).toThrow('This changed meanwhile.');
    expect(jobAt(c, 'Globex').status).toBe('ask');
  });

  const out = answer(c, globex, 'skip');
  const resumeOnly = c.certifications[0].id;
  const confirmed = read(out, 'resume', { jobs: [job('Globex', 'Intern', '2018')] });
  it.each<[string, Career, CareerEdit]>([
    ['a field of a job that is not in', out, { op: 'answer', answers: { [`${globex}:title`]: 'linkedin' } }],
    ['a field nobody is asked about', c, { op: 'answer', answers: { 'c1:place': 'resume' } }],
    ['a side that is not there', first({ jobs: [job('Acme', 'Engineer', '2022')] }), { op: 'answer', answers: { 'c1:title': 'linkedin' } }],
    ['keeping a pick there is none of', c, { op: 'answer', answers: { 'c1:title': 'mine' } }],
    ['yes to a field', c, { op: 'answer', answers: { 'c1:title': 'add' } }],
    ['a side for an item', c, { op: 'answer', answers: { [globex]: 'resume' } }],
    ['yes to a resume item', c, { op: 'answer', answers: { [resumeOnly]: 'skip' } }],
    ['a LinkedIn thing that is now on the resume', confirmed, { op: 'answer', answers: { [globex]: 'skip' } }],
    ['a line of a job that is not in', c, { op: 'answer', answers: { [line(c, 'Wrote docs.').id]: 'add' } }],
    ['a change to a job that is not in', c, { op: 'job', id: globex, set: { title: 'X' } }],
    ['a change to a line that is not in', c, { op: 'line', id: line(c, 'Wrote docs.').id, text: 'X' }],
    ['a line under a job that is not in', c, { op: 'addLine', job: globex, text: 'X' }],
    ['a removal of what is not in', c, { op: 'remove', id: globex }],
    ['a certification that is gone', c, { op: 'cert', id: 'c99', name: 'X', issuer: '', year: '' }],
    ['placing a line that is placed', c, { op: 'place', id: line(c, 'Built it.').id, to: 'summary' }],
    ['placing under a job that is not in', c, { op: 'place', id: line(c, 'Calm on-call.').id, to: globex }],
  ])('refuses %s as changed', (_name, from, e) => expect(() => applyEdit(from, e, 1)).toThrow('This changed meanwhile.'));

  it.each<[string, CareerEdit]>([
    ['Write dates like', { op: 'job', id: 'c1', set: { dates: 'Junk 2026' } }],
    ['Type the text.', { op: 'job', id: 'c1', set: { title: '' } }],
    ['Type the text.', { op: 'job', id: 'c1', set: { employer: '' } }],
    ['Type the text.', { op: 'addLine', job: 'c1', text: '' }],
    ['Type the name.', { op: 'cert', id: null, name: '', issuer: '', year: '' }],
    ['Write the year', { op: 'cert', id: null, name: 'X', issuer: '', year: '24' }],
  ])('says %j', (message, e) => expect(() => applyEdit(c, e, 1)).toThrow(message));

  it('seen ends the news', () => {
    const news = read(c, 'resume', { jobs: [] }, null, 9);
    expect(edit(news, { op: 'seen' }).news).toBeNull();
  });
});

describe('off lines (backlog 248)', () => {
  it('Undo of a removal puts an off line back still off, as the browser sends it', () => {
    const c = first({ summary: ['Builds tools.'] });
    c.summary[0].off = true;
    const removed = applyEdit(c, { op: 'remove', id: c.summary[0].id }, 1);
    const sent = CareerEdit.parse(JSON.parse(JSON.stringify({ op: 'undo', patches: removed.undo })));
    const back = applyEdit(removed.career, sent, 2);
    expect(back.undone).toBe(1);
    expect(back.career.summary).toEqual(c.summary);
  });
});
