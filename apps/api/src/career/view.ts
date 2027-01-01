import { ASKED, skillKey, type Asked, type Career, type CareerView, type Choice, type Job, type Line, type LineView, type CareerQuestion } from '@jh/shared';
import { allItems, fieldValue } from './merge';
import { norm, tokens } from './text';

/** The record as the page shows it, and the questions it still has or had. */

export type ViewInput = { resumeAt: number | null; linkedinAt: number | null; resumeText: string | null };

/** Whether a difference between the sources is waiting for the person; asked of jobs that are in. */
function fieldOpen(j: Job, f: Asked): boolean {
  const { resume, linkedin } = j.heads;
  const pick = j.picks[f];
  if (!pick) return !!resume && !!linkedin && linkedin[f] !== '' && norm(resume[f]) !== norm(linkedin[f]);
  return (['resume', 'linkedin'] as const).some((s) => {
    const says = j.heads[s]?.[f];
    if (says === undefined || (s === 'linkedin' && says === '')) return false;
    return norm(says) !== norm(pick.saw[s] ?? pick.value) && norm(says) !== norm(pick.value);
  });
}

/** `other` says the same years as `base` and gives months `base` does not. */
function addsMonths(base: string, other: string): boolean {
  const a = base.split(' - ');
  const b = other.split(' - ');
  return base !== other && a.length === b.length && a.every((part, i) => part === b[i] || part === b[i].replace(/^\D+ /, ''));
}

const day = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function fieldQuestion(j: Job, field: Asked, input: ViewInput): CareerQuestion {
  const pick = j.picks[field];
  const at = { resume: input.resumeAt, linkedin: input.linkedinAt };
  const options: CareerQuestion['options'] = (['resume', 'linkedin'] as const).flatMap((s) => (j.heads[s] ? [{ choice: s as Choice, value: j.heads[s][field], at: at[s] }] : []));
  /** The side that says the picked value; none does once it says something else, or is gone. */
  const same = pick && options.find((o) => norm(o.value) === norm(pick.value))?.choice;
  if (pick && !same) options.push({ choice: 'mine', value: pick.value, at: pick.at });
  let recommended: Choice;
  let why: string;
  const resume = j.heads.resume?.[field] ?? '';
  const linkedin = j.heads.linkedin?.[field] ?? '';
  if (pick) {
    recommended = same ?? 'mine';
    why = `You settled this on ${day(pick.at)}.`;
  } else if (!resume) {
    [recommended, why] = ['linkedin', 'Your resume gives none.'];
  } else if (field === 'dates' && (addsMonths(resume, linkedin) || addsMonths(linkedin, resume))) {
    [recommended, why] = [addsMonths(resume, linkedin) ? 'linkedin' : 'resume', 'Same years, and it adds the months.'];
  } else if ((input.linkedinAt ?? 0) > (input.resumeAt ?? Infinity)) {
    [recommended, why] = ['linkedin', 'LinkedIn is newer.'];
  } else [recommended, why] = ['resume', 'Your resume is newer.'];
  return {
    id: `${j.id}:${field}`, kind: 'field', field, open: fieldOpen(j, field), job: jobRef(j), options, recommended, why,
    picked: !pick ? null : same ?? 'you', value: pick?.value ?? null,
  };
}

const jobRef = (j: Job) => ({ id: j.id, title: fieldValue(j, 'title'), employer: fieldValue(j, 'employer') });

/** A LinkedIn thing that is asked, or was answered and is not on the resume. */
const asked = (x: { source: string; status: string; onResume?: string }) =>
  x.status === 'ask' || (x.source === 'linkedin' && !x.onResume && (x.status === 'in' || x.status === 'out'));

function itemQuestion(
  x: { id: string; status: string },
  kind: 'job' | 'line' | 'education' | 'certification',
  value: string,
  why: string,
  input: ViewInput,
  more: Pick<CareerQuestion, 'job' | 'detail' | 'text'>,
): CareerQuestion {
  const picked = x.status === 'ask' ? null : x.status === 'in' ? 'add' : 'skip';
  return {
    id: x.id, kind, open: x.status === 'ask', ...more, why,
    options: [{ choice: 'skip', value: '', at: null }, { choice: 'add', value, at: input.linkedinAt }],
    recommended: kind === 'line' && !more.job ? 'skip' : 'add',
    picked, value: picked && value,
  };
}

function questions(c: Career, input: ViewInput): CareerQuestion[] {
  const inJobs = c.jobs.filter((j) => j.status === 'in');
  const resumeWords = ` ${tokens(input.resumeText ?? '').map(skillKey).join(' ')} `;
  const lineQuestions = (lines: Line[], job?: Job) => lines.filter((l) => asked(l) && (l.status === 'ask' || l.adds !== undefined)).map((l) => {
    const why = !job ? 'A claim with no job named. Add it only if true.' : l.adds ? `New here: "${l.adds}"` : 'Your resume does not say this.';
    return itemQuestion(l, 'line', l.text, why, input, { ...(job && { job: jobRef(job) }), text: l.text });
  });
  const notListed = 'Your resume does not list it.';
  return [
    ...inJobs.flatMap((j) => ASKED.filter((f) => {
      const pick = j.picks[f];
      // The picks that came with a LinkedIn job's own "add" are not listed beside that answer.
      return fieldOpen(j, f) || (!!pick && !(j.source === 'linkedin' && !j.heads.resume && pick.by === 'linkedin'));
    }).map((f) => fieldQuestion(j, f, input))),
    ...c.jobs.filter(asked).map((j) => {
      const lacking = input.resumeText ? j.skills.find((s) => !resumeWords.includes(` ${tokens(skillKey(s)).map(skillKey).join(' ')} `)) : undefined;
      const detail = {
        title: fieldValue(j, 'title'), employer: fieldValue(j, 'employer'), dates: fieldValue(j, 'dates'), place: fieldValue(j, 'place'),
        lines: j.lines.filter((l) => l.status !== 'removed').map((l) => l.text),
      };
      const why = lacking ? `It names ${lacking}, which your resume does not.` : 'Being here does not put it on a resume.';
      return itemQuestion(j, 'job', [detail.title, detail.dates].filter(Boolean).join(', '), why, input, { job: jobRef(j), detail });
    }),
    ...inJobs.flatMap((j) => lineQuestions(j.lines, j)),
    ...lineQuestions([...c.summary, ...c.lists]),
    ...c.education.filter(asked).map((e) => {
      const text = [e.degree, e.school, e.year].filter(Boolean).join(', ');
      return itemQuestion(e, 'education', text, notListed, input, { text });
    }),
    ...c.certifications.filter(asked).map((e) => {
      const text = [e.name, e.issuer, e.year].filter(Boolean).join(', ');
      return itemQuestion(e, 'certification', text, notListed, input, { text });
    }),
  ];
}

const inRecord = <T extends { status: string }>(xs: T[]) => xs.filter((x) => x.status === 'in');
const lineViews = (lines: Line[]): LineView[] => inRecord(lines).map(({ id, text, source, onResume, off }) => ({ id, text, source, onResume, off }));
/** Newest first: by the last year and month, then the first. */
const when = (dates: string) => dates.split(' - ').reverse().map((part) => {
  if (part === 'Present') return '9999';
  const [year, month = ''] = part.split(' ').reverse();
  return `${year}${String('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(month) / 3 + 10)}`;
}).join(' ');

export function view(c: Career, input: ViewInput): Pick<CareerView, 'questions' | 'career' | 'unplaced' | 'news' | 'added' | 'gone'> {
  const jobs = inRecord(c.jobs).map((j) => ({
    id: j.id, source: j.source, onResume: j.onResume,
    title: fieldValue(j, 'title'), employer: fieldValue(j, 'employer'), place: fieldValue(j, 'place'), dates: fieldValue(j, 'dates'),
    lines: lineViews(j.lines), skills: j.skills,
  })).sort((a, b) => when(b.dates).localeCompare(when(a.dates)));
  const shown = new Set(jobs.flatMap((j) => [j.id, ...j.lines.map((l) => l.id)]));
  for (const x of inRecord([...c.summary, ...c.lists, ...c.unplaced, ...c.education, ...c.certifications])) shown.add(x.id);
  const count = (mark: string) => allItems(c).filter((x) => shown.has(x.id) && x.onResume === mark).length;
  return {
    questions: questions(c, input),
    career: allItems(c).length
      ? { jobs, education: inRecord(c.education), certifications: inRecord(c.certifications), summary: lineViews(c.summary), lists: lineViews(c.lists) }
      : null,
    unplaced: lineViews(c.unplaced),
    news: c.news,
    added: count('new'),
    gone: count('gone'),
  };
}
