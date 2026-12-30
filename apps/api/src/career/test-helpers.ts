import { emptyCareer, type Career, type CareerCompareCall, type CareerEdit } from '@jh/shared';
import { applyEdit } from './edit';
import { allLines, comparison, merge } from './merge';
import { norm, tokens, type Extract, type Kind } from './text';
import { view } from './view';

export const job = (employer: string, title: string, dates: string, lines: string[] = [], skills: string[] = []) => ({ head: { title, employer, place: '', dates }, lines, skills, words: tokens([title, employer, ...lines, ...skills].join(' ')) });
export const reading = (more: Partial<Extract>): Extract => {
  const read = { jobs: [], education: [], certifications: [], summary: [], lists: [], unplaced: [], ...more };
  return { ...read, words: more.words ?? norm(JSON.stringify(Object.values(read))) + norm(read.jobs.map((j) => Object.values(j.head).join(' ') + j.lines.join(' ')).join(' ')) };
};
export const said = (more: Partial<CareerCompareCall>): CareerCompareCall => ({ pairs: [], lines: [], ...more });
export const read = (c: Career, kind: Kind, more: Partial<Extract>, reply: CareerCompareCall | null = null, now = 1) => merge(c, kind, reading(more), reply, now);
export const first = (more: Partial<Extract>) => read(emptyCareer(), 'resume', more);
export const edit = (c: Career, e: CareerEdit, at = 1) => applyEdit(c, e, at).career;
export const answer = (c: Career, id: string, choice: 'add' | 'skip' | 'resume' | 'linkedin' | 'mine' | { value: string }, at = 1) => edit(c, { op: 'answer', answers: { [id]: choice } }, at);
export const jobAt = (c: Career, employer: string) => {
  const found = c.jobs.find((j) => [j.heads.resume?.employer, j.heads.linkedin?.employer].includes(employer));
  if (!found) throw new Error(`no job at ${employer}`);
  return found;
};
export const line = (c: Career, text: string) => {
  const found = allLines(c).find((l) => l.line.text === text);
  if (!found) throw new Error(`no line ${text}`);
  return found.line;
};
export const shown = (c: Career) => view(c, { resumeAt: 2, linkedinAt: 1, resumeText: null });
export { comparison };
