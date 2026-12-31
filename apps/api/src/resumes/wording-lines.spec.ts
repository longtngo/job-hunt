import { describe, expect, it } from 'vitest';
import { emptyCareer, prompts, type Block, type Job, type Line, type ResumeDoc } from '@jh/shared';
import { sourceText } from '../career/text';
import type { FoundTerm } from './wording-find';
import { homeLine, printedLines, promptInput, type PrintedLine } from './wording-lines';

const line = (id: string, text: string, kind: PrintedLine['kind'] = 'job'): PrintedLine => ({ id, text, kind, job: null });
const term = (name: string, hints: string[] = [], jobs = 3): FoundTerm => ({
  term: name, key: name.toLowerCase(), spellings: [name], jobs, group: 'worded', jobIds: [], hints,
});
const person = { fullName: 'Sam Rivera', email: 'sam@example.com', phone: '555-0100' };
const contact = sourceText('', 'resume', person);

describe('homeLine', () => {
  const observability = term('Observability', ['cloudwatch', 'alarms']);

  it('home: most evidence hits wins', () => {
    expect(homeLine(observability, [line('a', 'Read CloudWatch logs'), line('b', 'Set CloudWatch alarms')])).toBe('b');
  });

  it('home: a list line labelled Observability wins over a services line with more hits', () => {
    const lines = [
      line('job', 'Observability: owned the pager'),
      line('aws', 'AWS services: CloudWatch alarms', 'list'),
      line('obs', 'Observability: dashboards', 'list'),
    ];
    expect(homeLine(observability, lines)).toBe('obs');
  });

  it('home: a tie goes to the non-services list, then to the first printed', () => {
    const lines = [
      line('aws', 'AWS service: CloudWatch', 'list'),
      line('one', 'Tools: CloudWatch', 'list'),
      line('two', 'Also: CloudWatch', 'list'),
    ];
    expect(homeLine(observability, lines)).toBe('one');
  });

  it('a merged spelling\'s extra word does not name a list', () => {
    const caching = { ...term('Caching', ['redis']), spellings: ['Caching', 'cost caching'] };
    expect(homeLine(caching, [line('cost', 'Cost control: budgets', 'list'), line('stores', 'Stores: Redis', 'list')])).toBe('stores');
  });

  it('no hits and no label: null', () => {
    expect(homeLine(term('Node', ['node']), [line('a', 'Tools: Nodestream', 'list')])).toBeNull();
  });
});

describe('promptInput', () => {
  it('two terms on one line make one group', () => {
    const got = promptInput(
      [line('a', 'Ran Postgres behind a REST API'), line('b', 'Wrote to sam@example.com about Redis')],
      [term('PostgreSQL', ['postgres'], 9), term('Caching', ['redis']), term('RESTful', ['rest api'], 4)],
      [term('Kafka', [], 5)],
      [term('Scrum', ['postgres'], 6)],
      contact,
      null,
    );
    expect(got.groups).toEqual([{ lineId: 'a', terms: [{ term: 'PostgreSQL', jobs: 9 }, { term: 'RESTful', jobs: 4 }] }]);
    // Caching's one line is not sent, so no group asks for it: it is asked a home like the missing ones.
    expect(got.missing).toEqual([{ term: 'Kafka', jobs: 5 }, { term: 'Caching', jobs: 3 }, { term: 'Scrum', jobs: 6 }]);
  });

  it('I8: the prompt holds no name, phone or email even when a line carries them', () => {
    const lines = [
      line('n', 'Sam Rivera builds tills', 'summary'),
      line('e', 'Write to sam@example.com', 'summary'),
      line('p', 'Call 555-0100 any day', 'summary'),
      line('ok', 'Builds payment tills', 'summary'),
    ];
    const got = promptInput(lines, [], [], [], contact, null);
    expect(got.lines).toEqual([{ id: 'ok', kind: 'summary', text: 'Builds payment tills' }]);
    expect(prompts.resumeWording(got)).not.toMatch(/Sam|Rivera|example\.com|0100/);
  });

  it('I18: a line with a street address or the city is left out', () => {
    const lines = [
      line('street', 'Moved the servers to 40 Elm Road'),
      // The same accent, typed as a letter and a mark.
      line('city', 'Ran the office in MONTRE\u0301AL (East)'),
      line('ok', 'Ran the night shift'),
    ];
    const got = promptInput(lines, [], [], [], contact, ' Montre\u0301al (East) ');
    expect(got.lines.map((l) => l.id)).toEqual(['ok']);
  });
});

describe('promptInput names and places', () => {
  const sent = (texts: string[], city: string | null, who = contact) =>
    promptInput(texts.map((t, i) => line(String(i), t)), [], [], [], who, city).lines.map((l) => l.text);

  it('the city is found without its region, as a whole word', () => {
    expect(sent(['Ran the Port\u00a0Ely depot', 'Ran the night shift'], 'Port Ely, IL')).toEqual(['Ran the night shift']);
    expect(sent(['Ran the Ely depot', 'Likely the busiest', 'Read Elysian poems'], 'Ely')).toEqual(['Likely the busiest', 'Read Elysian poems']);
    // A value with no city before its comma hides nothing.
    expect(sent(['Ran the night shift.'], ', IL')).toEqual(['Ran the night shift.']);
  });

  it('a first or last name alone withholds a line; the same word in lower case does not', () => {
    const who = sourceText('', 'resume', { fullName: 'Will Q. Banks' });
    const lines = ['Asked Will to sign', 'The Banks account', 'Teams that will use food banks', 'Plan Q results'];
    expect(sent(lines, null, who)).toEqual(['Teams that will use food banks', 'Plan Q results']);
  });
});

describe('printedLines', () => {
  const rec = (id: string, status: Line['status'] = 'in'): Line => ({ id, source: 'resume', status, src: id, text: id });
  const job = (id: string, onResume: Job['onResume'], lines: Line[]): Job => ({
    id, source: 'resume', status: 'in', onResume, heads: {}, picks: {}, skills: [], lines,
  });
  const block = (...ids: string[]): Block => ({ kind: 'bullet', text: ids.join(' ') || 'Skills: Go', runs: [], ids });

  it('printedLines skips a removed line and a line of a job not on the resume', () => {
    const career = {
      ...emptyCareer(),
      summary: [rec('s'), rec('cut', 'removed')],
      lists: [rec('l')],
      unplaced: [rec('u')],
      jobs: [job('j1', 'yes', [rec('a')]), job('j2', 'gone', [rec('b')])],
    };
    const head: Block = { kind: 'job', id: 'j1', head: { title: 'Cook', employer: 'Contoso', place: '', dates: '' }, lines: ['Cook'] };
    const doc: ResumeDoc = {
      v: 1,
      sections: [
        { title: 'SUMMARY', blocks: [block('s'), block('cut'), block('u')] },
        { title: 'EXPERIENCE', blocks: [head, block('a'), block(), block('s', 'l'), block('b'), block('l')] },
      ],
    };
    expect(printedLines(doc, career)).toEqual([
      { id: 's', text: 's', kind: 'summary', job: null },
      { id: 'a', text: 'a', kind: 'job', job: 'j1' },
      { id: 'l', text: 'l', kind: 'list', job: null },
    ]);
  });
});

describe('promptInput: one home, one whole city', () => {
  it('I2: a term two lines hold is offered to one of them', () => {
    const got = promptInput([line('a', 'Ran Postgres'), line('b', 'Tuned Postgres')], [term('PostgreSQL', ['postgres'])], [], [], contact, null);
    expect(got.groups.map((g) => g.lineId)).toEqual(['a']);
  });

  it('I18: a city of two words is cut whole, not word by word', () => {
    const got = promptInput([line('a', 'Ran the San Jose office'), line('b', 'Ran the San Diego office')], [], [], [], contact, 'San Jose, CA');
    expect(got.lines.map((l) => l.id)).toEqual(['b']);
  });
});
