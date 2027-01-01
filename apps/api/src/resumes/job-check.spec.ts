import { describe, expect, it } from 'vitest';
import { emptyCareer, type Block, type Career, type Job, type Line, type ResumeDoc, type WordingChange } from '@jh/shared';
import { figuresOf, newLimits, sameFigures } from './figures';
import { checkAdded, checkReword, figureQuestion, newClaims } from './job-check';
import { buildContext, checkChange } from './wording-check';
import { printedLines } from './wording-lines';

const rec = (id: string, text: string, more: Partial<Line> = {}): Line => ({ id, source: 'resume', status: 'in', src: text, text, ...more });
const job = (id: string, lines: Line[], employer: string): Job => ({
  id, source: 'resume', status: 'in', onResume: 'yes', picks: {}, skills: [], lines,
  heads: { resume: { title: 'Developer', employer, place: 'Testville', dates: '2019 - 2021' } },
});
const career: Career = {
  ...emptyCareer(),
  summary: [rec('sum', 'Builds back ends in Python')],
  jobs: [
    job('j1', [
      rec('unit', 'Kept 240+ unit tests green'),
      rec('time', 'Cut a nightly run to 85 minutes'),
      rec('long', 'Ran the pilot for three months'),
      rec('span', 'Cut p99 from 40 to 60 ms'),
      rec('two', 'Ran 7 apps for 80 shops'),
      rec('rep', 'Ran 6 queues and 6 workers'),
      rec('fee', 'Sold plans at $45K+ a seat'),
      rec('quiz', 'Kept 240+ unit quizzes', { off: true }),
    ], 'Northwind Labs'),
    job('j2', [
      rec('same', 'Wrote 240+ unit checks'),
      rec('kind', 'Served 240+ users'),
      rec('bare', 'Held 240 seats'),
      rec('twice', 'Had 240+ unit and 240+ load checks'),
      rec('cut', 'Wrote 301 unit checks'),
      rec('gone', 'Wrote 240+ unit specs', { status: 'removed' }),
    ], 'Globex'),
  ],
};
const block = (l: Line): Block => ({ kind: 'bullet', text: l.text, runs: [], ids: [l.id] });
const doc: ResumeDoc = { v: 1, sections: [{ title: 'ALL', blocks: [...career.summary, ...career.jobs.flatMap((j) => j.lines.filter((l) => l.status === 'in' && !l.off))].map(block) }] };
const ctx = buildContext(doc, career, [], []);
const lines = printedLines(doc, career);
const facts = (...ids: string[]) => ids.map((id) => lines.find((l) => l.id === id)!);
const ask = (...words: string[]) => ({ ask: words.length ? words : null });
const drop = (why: string) => ({ drop: why });

const reword = (lineId: string, text: string) => checkReword(ctx, { lineId, old: ctx.lines.get(lineId)!.text, text, spellings: [] });

describe('figuresOf, sameFigures', () => {
  it.each([
    ['Ran it for three months', ['three months']],
    ['Cut it to $45K+, then 2x', ['$45K+', '2x']],
    ['From 1,480 -> 620 calls at p99', ['1,480→620 calls']],
    ['Cut p99 from 40 to 60 ms', ['40→60 ms']],
    ['Led 3-5 people twice', ['3', '5 people', 'twice']],
  ])('%s', (text, want) => expect(figuresOf(text).map((f) => `${f.token} ${f.after}`.trim())).toEqual(want));
  it('a from-to figure is not plain', () => expect(figuresOf('from 4 to 6, then 9 times').map((f) => f.plain)).toEqual([false, true]));

  it.each([
    ['85 minutes', '85 build minutes', true],
    ['85 minutes', '85 long slow build minutes', false],
    ['85 minutes', '85 hours', false],
    ['ran 85', 'ran 85 times', true],
    ['three months', 'Three months', true],
    ['three months', '3 months', false],
    ['three months', 'months', false],
    ['some months', 'three months', false],
    ['3 apps and 5 users', '5 apps and 3 users', false],
  ])('%s -> %s: %s', (old, text, same) => expect(sameFigures(old, text)).toBe(same));
});

describe('checkReword', () => {
  it('needs no term', () => expect(reword('unit', 'Kept 240+ unit tests passing')).toEqual(ask()));
  it('a new name is asked, as 247 asks it', () => expect(reword('unit', 'Kept 240+ unit tests green in Jenkins')).toEqual(ask('Jenkins')));
  it.each([
    ['unit', 'Kept 260+ unit tests green'],
    ['two', 'Ran 80 apps for 7 shops'],
    ['time', 'Cut a nightly run to 85 hours'],
    ['long', 'Ran the pilot for five months'],
    ['long', 'Ran the pilot for months'],
  ])('a changed, added or lost figure is dropped (%s: %s)', (id, text) => expect(reword(id, text)).toEqual(drop('numbers changed')));
  it.each([
    ['Saved $45K', 'Saved €45K'], ['Cut -5% off', 'Cut 5% off'],
  ])('a sign before a figure is part of it: %s -> %s', (old, text) => expect(sameFigures(old, text)).toBe(false));
  it.each([
    ['Cut cost by 40%', 'Cut cost to 40%', 'to 40%'],
    ['Ran at least 5 hosts', 'Ran 5 hosts', '5'],
    ['Ran 5 hosts', 'Ran up to 5 hosts', 'up to 5'],
  ])('a changed limiting word is asked: %s -> %s', (old, text, asked) => {
    expect(newLimits(old, text)).toEqual([asked]);
    expect(checkReword({ ...ctx, lines: new Map([['x', { id: 'x', text: old, kind: 'job', job: 'j1' }]]) }, { lineId: 'x', old, text, spellings: [] })).toEqual(ask(asked));
  });
  it('a limiting word that stays, or before a new figure, is not a changed one', () => {
    expect(newLimits('Cut cost by 40%', 'By 40% cost was cut')).toEqual([]);
    expect(newLimits('Cut cost by 40%', 'Cut cost to 30%')).toEqual([]);
  });
  it('a small word after a figure is no next word', () => expect(sameFigures('Ran 5 for them', 'Ran 5 with them')).toBe(true));
  it('a figure with a word finds it before one without takes it', () => expect(sameFigures('Kept 240, then 240 tests', 'Kept 240 tests, then 240')).toBe(true));
  it('a line that changed is still dropped', () =>
    expect(checkReword(ctx, { lineId: 'unit', old: 'Kept tests', text: 'Kept all tests', spellings: [] })).toEqual(drop('the line changed')));

  it.each(['certified', 'certifications', 'licensed', 'degree', "bachelor's", 'master’s', 'doctorate', 'PhD', 'clearance', 'citizen', 'citizenship', 'authorized',
    'led', 'lead', 'leads', 'Leading', 'managed', 'managing', 'founded', 'owned', 'headed', 'directed'])('a new word of standing is asked: %s', (word) =>
    expect(reword('unit', `Kept 240+ unit tests green, ${word}`)).toEqual(ask(word)));
  it.each(['manage', 'manager', 'owns', 'owner', 'heading', 'directs', 'director', 'founding', 'founder', 'leader', 'certify', 'certificate', 'license', 'licence',
    'masters', 'degrees', 'bachelors', 'citizens', 'authorised', 'authorization', 'supervised', 'oversaw', 'mentoring'])('a form of one is asked: %s', (word) =>
    expect(reword('unit', `Kept 240+ unit tests green, ${word}`)).toEqual(ask(word)));
  const lines1 = (old: string, text: string) => checkReword({ ...ctx, lines: new Map([['x', { id: 'x', text: old, kind: 'job' as const, job: 'j1' }]]) }, { lineId: 'x', old, text, spellings: [] });
  it.each([
    ['Reported to the manager', 'Managed the team', 'Managed'],
    ['Rotated the certificates', 'Is certified in them', 'certified'],
    ['Built the authorization', 'Authorized to build', 'Authorized'],
    ['Was head chef', 'Was head of chefs', 'head of'],
  ])('another form of a word is a new claim: %s -> %s', (old, text, asked) => expect(lines1(old, text)).toEqual(ask(asked)));
  it.each([
    ['Ran three of five hosts', 'Ran five of three hosts', ['five', 'three']],
    ['Fixed two in ten bugs', 'Fixed ten in two bugs', ['ten', 'two']],
  ])('number words that changed places are asked: %s', (old, text, asked) => expect(lines1(old, text)).toEqual(ask(...asked)));
  it.each([
    ['Sold at $45K a year', 'Sold at $45K a month'],
    ['Ran 5 per day', 'Ran 5 per hour'],
    ['Paid 5 an hour', 'Paid 5 an item'],
    ['Sold at $45K', 'Sold at $45K a year'],
    ['Sold at $45K/year', 'Sold at $45K/month'],
    ['Ran 5 deploys per day', 'Ran 5 deploys per hour'],
    ['Ran it 5 times a day', 'Ran it 5 times a week'],
    ['Ran 5 deploys', 'Ran 5 deploys per hour'],
    ['Ran 3 apps', 'Ran 3 apps a year'],
    ['Ran 5 nightly jobs each day', 'Ran 5 nightly jobs every week'],
    ['Ran 5 deploys to production per day', 'Ran 5 deploys to production per hour'],
    ['Ran 5 deploys to the main production fleet every day', 'Ran 5 deploys to the main production fleet every week'],
    ['Ran 5 deploys to production daily', 'Ran 5 deploys to production hourly'],
    ['Ran 5 deploys', 'Ran 5 deploys nightly'],
    ['Sold 5 seats in all regions /month', 'Sold 5 seats in all regions /year'],
  ])('the unit after "a", "an" or "per" is part of the figure: %s -> %s', (old, text) => expect(lines1(old, text)).toEqual(drop('numbers changed')));
  it('the same unit said another way is the same figure', () => expect(sameFigures('5 a day, $45K per year', '5 per day, $45K/year')).toBe(true));
  it('a unit said as an adverb is the same figure', () => expect(sameFigures('Ran 5 deploys per day', 'Ran 5 deploys daily')).toBe(true));
  it.each([
    'Kept 5 hosts, one per rack', 'Kept 5 hosts; paged per alert', 'Kept 5 hosts. Paged per alert', 'Kept 5 hosts with 2 spares per rack', 'Kept 5 hosts for the daily-standup tool', 'Kept 5 hosts for the nightly job',
  ])('a unit past the clause, or a word that only names a thing, is not the figure\'s: %s', (text) => expect(figuresOf(text)[0].unit).toBe(''));
  it.each([
    ['₹45K', '45K'], ['₩ 45K', '45K'], ['45K €', '45K'], ['45K€', '45K £'], ['−5%', '5%'], ['+5%', '5%'], ['≈85', '85'], ['–5%', '5%'], ['< 85', '85'], ['≥ 85', '> 85'], ['~ 85', '85'],
  ])('a sign or currency around a figure is part of it: %s -> %s', (old, text) => expect(sameFigures(`Cut ${old} off`, `Cut ${text} off`)).toBe(false));
  it('a dash between two numbers is a range, not a sign', () => expect(figuresOf('Ran 3 –5 hosts, 10% – 20% of them – 7 idle').map((f) => f.token)).toEqual(['3', '5', '10%', '20%', '7']));
  // Measured 2.5 s when every figure was looked back from over the whole text.
  it('a long run of signs and spaces is read in time', () => {
    const from = performance.now();
    figuresOf(`${'−'.repeat(1000)}x${' 5'.repeat(500)}`);
    expect(performance.now() - from).toBeLessThan(200);
  });
  it('"No one" is no figure', () => expect(figuresOf('No one left, no-one stayed, one did').map((f) => f.token)).toEqual(['one']));
  it.each(['misled', 'mastered', 'direct', 'found', 'head'])('not a word of standing: %s', (word) => expect(reword('unit', `Kept 240+ unit tests green, ${word}`)).toEqual(ask()));
  it('LED does not stand for led', () =>
    expect(checkReword({ ...ctx, lines: new Map([['x', { id: 'x', text: 'Drove LED boards', kind: 'job', job: 'j1' }]]) }, { lineId: 'x', old: 'Drove LED boards', text: 'Led LED boards', spellings: [] })).toEqual(ask('Led')));
  it('a word of standing the old line has is not asked', () =>
    expect(checkReword({ ...ctx, lines: new Map([['x', { id: 'x', text: 'Led the team', kind: 'job', job: 'j1' }]]) }, { lineId: 'x', old: 'Led the team', text: 'The team, led', spellings: [] })).toEqual(ask()));
});

describe('checkAdded', () => {
  const add = (text: string, ids = ['unit', 'time'], under = 'j1') => checkAdded(ctx, { under, facts: facts(...ids), text });
  it('a line made of its facts passes', () => expect(add('Kept 240+ unit tests and a nightly run cut to 85 minutes')).toEqual(ask()));
  it('the summary takes facts of any job', () => expect(add('Wrote 240+ unit tests', ['unit', 'same'], 'summary')).toEqual(ask()));
  it.each([
    ['a fact of another job', 'Wrote checks', ['unit', 'same'], 'j1', "a fact of another job"],
    ['a job that does not print', 'Wrote checks', ['unit'], 'j9', 'not a printed job'],
    ['no fact', 'Wrote checks', [], 'j1', 'no fact'],
    ['a figure no fact has', 'Kept 260+ unit tests', ['unit'], 'j1', 'a figure no fact has'],
    ['a number word no fact has', 'Kept tests for two years', ['unit'], 'j1', 'a figure no fact has'],
    ['an employer no fact names', 'Kept tests at Globex', ['unit'], 'j1', 'adds a date, title or employer'],
    ['a printed line', 'served 240+  users', ['kind'], 'j2', 'already a line'],
  ])('%s is dropped', (_, text, ids, under, why) => expect(add(text, ids, under)).toEqual(drop(why)));
  it('a head a fact holds is kept', () => {
    const fact = { id: 'f', text: 'Moved Globex to new hosts', kind: 'job' as const, job: 'j1' };
    expect(checkAdded(ctx, { under: 'j1', facts: [fact], text: 'Moved Globex hosts' })).toEqual(ask());
  });
  it('a figure with another next word is asked', () => expect(add('A nightly run of 85 hours')).toEqual(ask('85')));
  it('a figure with no next word on either side is not asked', () => expect(add('Unit tests kept green: 240+')).toEqual(ask()));
  const made = (text: string, ...said: string[]) => checkAdded(ctx, { under: 'j1', facts: said.map((t, i) => ({ id: `f${i}`, text: t, kind: 'job' as const, job: 'j1' })), text });
  it('a fact with no next word answers for the figure', () => expect(made('Kept 240 hosts', 'Held 240')).toEqual(ask()));
  it('only the facts and My skills allow a name: not the job, the lists or the summary', () => {
    expect(made('Kept it in Python', 'Kept it')).toEqual(ask('Python'));
    expect(checkAdded({ ...ctx, mine: ['Kafka'] }, { under: 'j1', facts: facts('unit'), text: 'Kept 240+ unit tests on Kafka' })).toEqual(ask());
  });
  it('figures that changed places are asked', () => {
    expect(made('Saved 60% of cost, 40% of time', 'Saved 40% of cost, 60% of time')).toEqual(ask('60%', '40%'));
    expect(made('Saved 40% of cost and 60% of time', 'Saved 40% of cost, 60% of time')).toEqual(ask());
    expect(made('Ran 5 hosts for 3 teams', 'Had 3 teams', 'Ran 5 hosts')).toEqual(ask());
  });
  it.each([
    ['Had five hosts', 'Had twenty-five hosts', 'five'],
    ['Had 3 people', 'Had 3-5 people', '3'],
    ['Had 5 people', 'Had 3-5 people', '5'],
  ])('a part of a figure is asked: %s', (text, fact, asked) => expect(made(text, fact)).toEqual(ask(asked)));
  it('a whole compound figure is not asked', () => expect(made('A twenty-five host fleet, 3-5 people', 'Ran twenty-five host fleet', '3-5 people')).toEqual(ask()));
  it('a figure with another unit is no fact’s figure', () => expect(made('Sold at $45K a month', 'Sold seats for $45K a year')).toEqual(drop('a figure no fact has')));
  it('a number word out of a longer number is asked', () => expect(made('Had five hosts', 'Had a hundred and five hosts')).toEqual(ask('five')));
  it('a lost sign is no fact’s figure', () => expect(made('Cut 5% off', 'Cut -5% off')).toEqual(drop('a figure no fact has')));
  it('a changed limiting word is asked', () => expect(made('Ran over 5 hosts', 'Ran 5 hosts')).toEqual(ask('over 5')));
  it('a name no fact or list holds is asked', () => expect(add('Kept 240+ unit tests in Jenkins')).toEqual(ask('Jenkins')));
  it('a word of standing no fact holds is asked', () => {
    expect(add('Led 240+ unit tests')).toEqual(ask('Led'));
    const fact = { id: 'f', text: 'Led a team', kind: 'job' as const, job: 'j1' };
    expect(checkAdded(ctx, { under: 'j1', facts: [fact], text: 'A team led by me' })).toEqual(ask());
  });
});

describe('checkChange with facts', () => {
  const typed = (old: string, text: string, told?: string[]) =>
    checkChange(ctx, { lineId: 'unit', job: null, old, text, spellings: [], typed: true, others: new Set(), needTerm: false, facts: told });
  it('a figure and a name that stand in a fact are not asked', () => {
    expect(typed('Kept tests', 'Kept 40 tests in Jenkins', ['Had 40 tests in Jenkins'])).toEqual(ask());
    expect(typed('Kept tests', 'Cut p99 from 40 to 60 ms', ['Cut p99 from 40 to 60 ms'])).toEqual(ask());
    expect(typed('Kept tests', 'Kept tests at Globex', ['Tests of Globex'])).toEqual(ask());
  });
  it.each([
    ['another figure', 'Kept 40 tests', 'Had 40,000 tests', '40'],
    ['another next word', 'Kept 40 hosts', 'Had 40 tests', '40'],
  ])('a fact with %s does not answer', (_, text, fact, asked) => expect(typed('Kept tests', text, [fact])).toEqual(ask(asked)));
  it('a figure of the old line that moved is asked though a fact holds it', () =>
    expect(typed('Kept 240+ unit tests', 'Kept 240+ load checks', ['Ran 240+ load checks'])).toEqual(ask('240+')));
  it('AI text still needs a term unless the caller says not', () => {
    const c = { lineId: 'unit', job: null, old: 'Kept 240+ unit tests green', text: 'Kept 240+ unit tests passing', spellings: [], typed: false, others: new Set<string>() };
    expect(checkChange(ctx, c)).toEqual(drop('no term'));
  });
});

const change = (lineId: string | null, more: Partial<WordingChange> = {}): WordingChange => ({
  id: 'w1', lineId, job: null, kind: 'reworded', terms: [], plus: [], old: '', ai: '', text: '', reason: '', checked: null, status: 'new', ...more,
});

describe('figureQuestion', () => {
  const q = (id: string, text: string) => figureQuestion(career, change(id), text);

  it('one figure for one is swapped in the fact’s own words', () => {
    expect(q('long', 'Led the pilot for five months')).toEqual({ fact: 'Ran the pilot for three months', now: 'Ran the pilot for five months', edit: false, also: [] });
    expect(q('time', 'Nightly run to 80 minutes')).toMatchObject({ now: 'Cut a nightly run to 80 minutes', edit: false });
  });
  it.each([
    ['from A to B', 'span', 'Cut p99 from 40 to 25 ms'],
    ['two figures', 'two', 'Ran 9 apps for 90 shops'],
    ['a figure that stands twice', 'rep', 'Ran 6 queues and 8 workers'],
    ['a figure with a new word after it', 'time', 'Cut a nightly run to 2 hours'],
    ['a figure moved while another changed', 'two', 'Ran 80 apps for 9 shops'],
  ])('%s: the person corrects the line', (_, id, text) => {
    const fact = lines.find((l) => l.id === id)!.text;
    expect(q(id, text)).toMatchObject({ fact, now: fact, edit: true });
  });
  it('an added figure says so', () => expect(q('unit', 'Kept 240+ unit tests green on 12 hosts')).toEqual({ added: true }));
  it.each([
    ['only the next word', 'time', 'Cut a nightly run to 85 hours'],
    ['two figures that changed places', 'two', 'Ran 80 apps for 7 shops'],
    ['a figure taken away', 'two', 'Ran apps for 80 shops'],
    ['the same figures', 'unit', 'Kept 240+ unit tests always green'],
  ])('%s asks nothing', (_, id, text) => expect(q(id, text)).toBeNull());

  it('every other line with the same bare value, ticked only when its word agrees', () => {
    expect(q('unit', 'Kept 260+ unit tests green')).toEqual({
      fact: 'Kept 240+ unit tests green',
      now: 'Kept 260+ unit tests green',
      edit: false,
      also: [
        { lineId: 'quiz', text: 'Kept 240+ unit quizzes', now: 'Kept 260+ unit quizzes', same: true },
        { lineId: 'same', text: 'Wrote 240+ unit checks', now: 'Wrote 260+ unit checks', same: true },
        { lineId: 'kind', text: 'Served 240+ users', now: 'Served 260+ users', same: false },
        { lineId: 'bare', text: 'Held 240 seats', now: null, same: false },
        { lineId: 'twice', text: 'Had 240+ unit and 240+ load checks', now: null, same: false },
      ],
    });
  });
  const one = (line: string, typedText: string, ...others: string[]) =>
    figureQuestion({ ...emptyCareer(), summary: [rec('a', line), ...others.map((t, i) => rec(`o${i}`, t))] }, change('a'), typedText);
  it.each([
    ['Saved $45K', 'Saved €45K'], ['Saved €45K', 'Saved €50K'], ['Saved £45K', 'Saved £50K'], ['Cut -5% off', 'Cut 6% off'], ['Ran ~85 jobs', 'Ran ~90 jobs'],
    ['Took 3-5 hosts', 'Took 3-9 hosts'], ['Had twenty-five hosts', 'Had twenty-six hosts'], ['Shipped v1.2 days early', 'Shipped v1.3 days early'],
    ['Came 1st of all', 'Came 2nd of all'], ['Ran for three months', 'Ran for 5 months'], ['Ran 5 hosts', 'Ran five hosts'], ['Ran 5 hosts', 'Ran over 9 hosts'],
    ['Saved € 45K', 'Saved € 50K'], ['Saved 45K €', 'Saved 50K €'], ['Had a hundred and five hosts', 'Had a hundred and six hosts'], ['Had one hundred hosts', 'Had one thousand hosts'],
    ['Cut a run to 85', 'Cut a run to 2 hours'], ['Sold at $45K a year', 'Sold at $45K a month'], ['Ran 5 per day', 'Ran 5 per hour'],
  ])('not a plain swap: %s -> %s', (line, typedText) => expect(one(line, typedText)).toMatchObject({ now: line, edit: true }));
  it('a swapped word keeps the capital', () => expect(one('One day runs', 'two day runs')).toMatchObject({ now: 'Two day runs', edit: false }));
  it.each([
    ['Ran 5 hosts', 'Ran 9 hosts', 'Took 3-5 hosts'],
    ['Ran five hosts', 'Ran six hosts', 'Had twenty-five hosts'],
    ['Ran 5 hosts', 'Ran 9 hosts', 'Ran over 5 hosts'],
  ])('another line that cannot be swapped is not ticked: %s, %s', (line, typedText, other) =>
    expect(one(line, typedText, other)).toMatchObject({ edit: false, also: [{ text: other, now: null, same: false }] }));
  it('a line that says the figure as a rate is offered too, unticked also under the same word; its rate stays', () =>
    expect(one('Served 240 clients', 'Served 300 clients', 'Sent 240 invoices a day', 'Met 240 clients per month')).toMatchObject({
      also: [{ now: 'Sent 300 invoices a day', same: false }, { now: 'Met 300 clients per month', same: false }],
    }));
  it('a rate written with "/" is the word after its figure', () =>
    expect(one('Saved $45K+/month in savings', 'Saved $50K+/month in savings', 'Made $45K+/month in savings')).toMatchObject({
      also: [{ now: 'Made $50K+/month in savings', same: true }],
    }));
  it('a rate with no word after it is ticked only where the word before it is the same', () =>
    expect(one('Saved $45K+/month', 'Saved $50K+/month', 'Was earning $45K+/month', 'Saved $45K+/month', 'Saved $45K+/month in fees')).toMatchObject({
      also: [{ now: 'Was earning $50K+/month', same: false }, { now: 'Saved $50K+/month', same: true }, { same: false }],
    }));
  it('two figures without a next word are not ticked', () => expect(one('Held 240', 'Held 260', 'Saw 240.')).toMatchObject({ also: [{ now: 'Saw 260.', same: false }] }));
  it('the unit is ignored in finding them, and no swap is offered across it', () => {
    const record = { ...career, summary: [rec('pct', 'Saved 45% of $45K+')] };
    expect(figureQuestion(record, change('fee'), 'Sold plans at $50K+ a seat')).toMatchObject({ also: [{ lineId: 'pct', now: null, same: false }] });
  });
  it('a line the person corrects offers no swap elsewhere', () =>
    expect(figureQuestion(career, change('unit'), 'Kept 260+ load tests')).toMatchObject({ edit: true, also: expect.arrayContaining([expect.objectContaining({ lineId: 'same', now: null })]) }));
  it('a figure a second fact of the change holds is not new', () =>
    expect(figureQuestion(career, change('unit', { facts: [{ id: 'two', text: 'x' }] }), 'Kept 240+ unit tests on 7 apps')).toBeNull());
  it('an added line swaps in the fact that holds the figure', () => {
    const c = change(null, { kind: 'added', job: 'j1', ai: 'Ran the pilot for three months', facts: [{ id: 'unit', text: 'x' }, { id: 'long', text: 'x' }] });
    expect(figureQuestion(career, c, 'Ran the pilot for five months')).toMatchObject({ fact: 'Ran the pilot for three months', now: 'Ran the pilot for five months', edit: false });
  });
  it('a swap longer than a line may be is left to My career', () => {
    const long = `Ran 5 hosts ${'x'.repeat(1988)}`;
    const record = { ...career, summary: [rec('a', 'Ran 5 hosts'), rec('b', long)] };
    expect(figureQuestion(record, change('a'), 'Ran 500 hosts')).toMatchObject({ also: [{ lineId: 'b', now: null, same: false }] });
  });
  it('"a" before a thing is no rate: the figure swaps, and the other line saying it is offered, unticked', () => {
    const record = { ...career, summary: [rec('a', 'Cut load time by 35% with a new cache'), rec('b', 'Cut load time by 35% on the shop pages')] };
    expect(figureQuestion(record, change('a'), 'Cut load time by 40% with a new cache')).toEqual({
      fact: 'Cut load time by 35% with a new cache', now: 'Cut load time by 40% with a new cache', edit: false,
      also: [{ lineId: 'b', text: 'Cut load time by 35% on the shop pages', now: 'Cut load time by 40% on the shop pages', same: false }],
    });
  });
  it.each([['Sold at $45K a head', 'Sold at $45K a seat'], ['Ran 5 times a day', 'Ran 5 times a week']])('a rate still: %s -> %s', (line, typedText) =>
    expect(one(line, typedText)).toMatchObject({ edit: true }));
  it('a typed note with a figure has only added it', () => expect(figureQuestion(career, change(null, { kind: 'added', job: 'j1' }), 'Fixed 9 bugs')).toEqual({ added: true }));
});

describe('newClaims', () => {
  it('knows a granted name in any case, and back end and Node.js written either way', () => {
    expect(newClaims('Built it', 'Built it with typescript', ['TypeScript'], [])).toEqual([]);
    expect(newClaims('Built back ends in Node', 'Built backends in Node.js', [], [])).toEqual([]);
    expect(newClaims('Built the backend', 'Built the back end', [], [])).toEqual([]);
    expect(newClaims('Built it', 'Built the backend', [], [])).toEqual(['backend']);
  });
});
