import { emptyCareer, type Block, type Career, type Head, type Job, type Line, type Study } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { buildDocument, type BuildInput } from './document';

const person = { fullName: 'Alex Doe', email: 'alex@example.com', phone: '555-0100' };

let n = 0;
const line = (src: string, over: Partial<Line> = {}): Line => ({ id: `c${++n}`, source: 'resume', status: 'in', onResume: 'yes', src, text: src, ...over });
const career = (over: Partial<Career>): Career => ({ ...emptyCareer(), ...over });
const input = (lines: string[], over: Partial<BuildInput> = {}): BuildInput =>
  ({ text: lines.join('\n'), career: career({}), emphasis: null, person, city: 'Springfield', ...over });
const doc = (i: BuildInput) => {
  const out = buildDocument(i);
  if (!('doc' in out)) throw new Error(`refused: ${JSON.stringify(out.refused)}`);
  return out.doc;
};
const texts = (i: BuildInput) => doc(i).sections.flatMap((s) => s.blocks).map((b) => ('text' in b ? b.text : b.lines.join(' / ')));

const HEADER = ['Alex Doe', 'Springfield • 555-0100 • alex@example.com'];

describe('lines, headings and placed items', () => {
  const summary = line('I build web services that scale.', { id: 's1', text: 'I build web services at scale.' });
  const cut = line('Cut costs by half', { id: 'l1' });
  const text = [...HEADER, 'SUMMARY', 'I build web services that', 'scale.', 'Key Accomplishments:', '• Cut costs by half'];
  const base = input(text, { career: career({ summary: [summary], lists: [cut] }) });

  it('drops the name and contact lines, places a two-line item by its src and prints the record text (I8)', () => {
    const d = doc(base);
    expect(JSON.stringify(d)).not.toMatch(/555-0100|alex@example\.com|Alex Doe/);
    expect(d).toEqual({
      v: 1,
      sections: [{ title: 'SUMMARY', blocks: [
        { kind: 'plain', text: 'I build web services at scale.', runs: [], ids: ['s1'] },
        { kind: 'label', text: 'Key Accomplishments:', runs: [], ids: [] },
        { kind: 'bullet', text: 'Cut costs by half', runs: [], ids: ['l1'] },
      ] }],
    });
  });

  it('an item that is not in consumes its lines and prints nothing, before any heading too', () => {
    const gone = [line('Old intro', { status: 'removed' }), line('Left out, over two lines', { status: 'out' })];
    expect(texts(input(['Old intro', 'SUMMARY', 'Left out, over', 'two lines'], { career: career({ summary: gone }) }))).toEqual([]);
  });

  it('a label line stays; an unmatched long line refuses with its position (I6)', () => {
    const long = 'Volunteer mentor at Code Club, 2019 - 2021';
    expect(buildDocument({ ...base, text: [...text, long].join('\n') })).toEqual({ refused: { line: 8, text: long } });
  });

  it('a label is short, not a bullet and ends in a colon; anything else refuses', () => {
    for (const bad of ['• Tools:', 'A label that goes on for more than forty chars:', 'Short line']) {
      expect(buildDocument(input(['SUMMARY', bad]))).toEqual({ refused: { line: 2, text: bad } });
    }
  });

  it('refuses a placed block before any heading', () => {
    expect(buildDocument(input(['Stray words', 'SUMMARY'], { career: career({ summary: [line('Stray words')] }) })))
      .toEqual({ refused: { line: 1, text: 'Stray words' } });
  });

  it('a running header between two lines of a bullet is dropped first, so the bullet still places (I6)', () => {
    const header = 'Alex Doe 555-0100 alex@example.com';
    const bullet = line('Led the move to containers.');
    expect(texts(input([header, 'EXPERIENCE', '• Led the move to', header, 'containers.'], { career: career({ lists: [bullet] }) })))
      .toEqual(['Led the move to containers.']);
  });

  it('drops a line only in the header or repeated, and only when nothing but name, city and contact is in it', () => {
    // A contact line once in the body is not the header.
    expect(buildDocument(input(['SUMMARY', 'alex@example.com']))).toEqual({ refused: { line: 2, text: 'alex@example.com' } });
    // Below the header, a repeated line with words beside the contact value is not dropped.
    const asked = 'Ask me at alex@example.com';
    expect(buildDocument(input(['SUMMARY', asked, asked]))).toEqual({ refused: { line: 2, text: asked } });
    // Nor is a header line with no name or contact.
    expect(buildDocument(input(['Springfield', 'SUMMARY']))).toEqual({ refused: { line: 1, text: 'Springfield' } });
  });

  it('drops a header line with a contact value, whatever else is on it', () => {
    expect(texts(input(['Alex Doe', 'Springfield, IL 62704 • 555-0100 • alex@example.com', 'SUMMARY']))).toEqual([]);
  });

  it('a bullet in capitals is a bullet, not a heading', () => {
    const d = doc(input(['SKILLS', '• AWS, SQL'], { career: career({ lists: [line('AWS, SQL')] }) }));
    expect(d.sections.map((s) => [s.title, s.blocks.map((b) => b.kind)])).toEqual([['SKILLS', ['bullet']]]);
  });

  it('a name in capitals is the header, not a heading', () => {
    expect(doc(input(['ALEX DOE', 'alex@example.com', 'SUMMARY'])).sections.map((s) => s.title)).toEqual(['SUMMARY']);
  });

  it('an all-capitals line up to 40 characters is a heading; one ending in ":" or "." is not', () => {
    const forty = 'SELECTED TALKS AND COMMUNITY WORK OF ME.';
    const titles = ['Work History', 'VOLUNTEERING', forty.slice(0, -1) + 'S'];
    expect(doc(input(titles)).sections.map((s) => s.title)).toEqual(titles);
    for (const not of [forty, `${forty.slice(0, -1)}SS`, '2019 - 2021', 'Volunteering']) {
      expect(buildDocument(input(['SUMMARY', not]))).toEqual({ refused: { line: 2, text: not } });
    }
    expect(texts(input(['SUMMARY', 'TOOLS:']))).toEqual(['TOOLS:']);
  });

  it('takes the longest run, each item once, and the summary before the lists', () => {
    const items = career({
      lists: [line('Shipped it', { text: 'short' }), line('Shipped it for Acme.', { text: 'long' }), line('Twice', { text: 'from the lists' })],
      summary: [line('Twice', { text: 'from the summary' })],
    });
    expect(texts(input(['SUMMARY', 'Shipped it', 'for Acme.', 'Twice', 'Twice'], { career: items }))).toEqual(['long', 'from the summary', 'from the lists', 'short']);
  });

  it('joins at most eight lines into one item', () => {
    const words = 'one two three four five six seven eight nine'.split(' ');
    const of = (count: number) => buildDocument(input(['SUMMARY', ...words.slice(0, count)], { career: career({ summary: [line(words.slice(0, count).join(' '))] }) }));
    expect(of(8)).toHaveProperty('doc');
    expect(of(9)).toEqual({ refused: { line: 2, text: 'one' } });
  });

  it('keeps an emphasis run only while its words are still printed', () => {
    const emphasis = [[], [{ s: 'half', b: true as const }], [{ s: 'costs', i: true as const }]];
    const runs = (printed: string) => {
      const [b] = doc(input(['SUMMARY', 'Cut costs by', 'half'], { emphasis, career: career({ summary: [line('Cut costs by half', { text: printed })] }) })).sections[0].blocks;
      return 'runs' in b ? b.runs : null;
    };
    expect(runs('Cut costs by half')).toEqual([{ s: 'half', b: true }, { s: 'costs', i: true }]);
    expect(runs('Cut costs by 30%')).toEqual([{ s: 'costs', i: true }]);
  });
});

const HEAD: Head = { title: 'Senior Engineer', employer: 'Acme', place: 'Full Remote', dates: 'Feb 2021 - May 2024' };
const pick = (value: string) => ({ by: 'you' as const, value, at: 0, saw: {} });
const job = (over: Partial<Job> = {}, head: Partial<Head> = {}): Job =>
  ({ id: `j${++n}`, source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { ...HEAD, ...head } }, picks: {}, lines: [], skills: [], ...over });
const study = (over: Partial<Study> = {}): Study =>
  ({ id: `e${++n}`, source: 'resume', status: 'in', onResume: 'yes', degree: 'BSc Computing', school: 'State University', year: '2016', ...over });
const blocks = (i: BuildInput): Block[] => doc(i).sections.flatMap((s) => s.blocks);
const jobHead = (i: BuildInput) => blocks(i).find((b) => b.kind === 'job') as Extract<Block, { kind: 'job' | 'education' }>;
const HEAD_LINES = ['Senior Engineer', 'Acme • Full Remote • Feb 2021 - May 2024'];
const under = (jobs: Job[], meta = HEAD_LINES[1]) => input(['EXPERIENCE', 'Senior Engineer', meta], { career: career({ jobs }) });

describe('job heads', () => {
  it('keeps its meta line and swaps only the picked dates segment', () => {
    const b = jobHead(under([job({ id: 'j', picks: { dates: pick('Feb 2021 - Jun 2024') } })]));
    expect(b).toEqual({
      kind: 'job', id: 'j',
      head: { ...HEAD, dates: 'Feb 2021 - Jun 2024' },
      lines: ['Senior Engineer', 'Acme • Full Remote • Feb 2021 - Jun 2024'],
    });
  });

  it('swaps the title, employer and place, drops an emptied part and adds a field the line never had', () => {
    const lines = (picks: Job['picks'], head: Partial<Head> = {}, meta?: string) => jobHead(under([job({ picks }, head)], meta)).lines;
    expect(lines({ title: pick('Lead'), employer: pick('Initech'), place: pick('Berlin') }, {}, 'Acme | Full Remote | Contract | Feb 2021 - May 2024'))
      .toEqual(['Lead', 'Initech | Berlin | Contract | Feb 2021 - May 2024']);
    expect(lines({ place: pick('') }, {}, 'Acme · Full Remote · Feb 2021 - May 2024')[1]).toBe('Acme · Feb 2021 - May 2024');
    expect(lines({ place: pick('Berlin') }, { place: '' }, 'Acme • Feb 2021 - May 2024')[1]).toBe('Acme • Feb 2021 - May 2024 • Berlin');
    // A year in the employer's name is not the dates; a pick that says what the resume said keeps the resume's spelling.
    expect(lines({ dates: pick('2022') }, { employer: 'Studio 2000' }, 'Studio 2000 • Feb 2021 - May 2024')[1]).toBe('Studio 2000 • 2022');
    expect(lines({ dates: pick(HEAD.dates) }, {}, 'Acme • February 2021 - May 2024')[1]).toBe('Acme • February 2021 - May 2024');
  });

  it('tells two jobs of one name apart by their dates, a start without a year taking the end year', () => {
    const jobs = [job({ id: 'old' }), job({ id: 'new' }, { dates: 'Feb 2026 - May 2026' })];
    expect(jobHead(under(jobs, 'Acme • February - May 2026')).id).toBe('new');
    // Alone, a job matches whatever its dates say.
    expect(jobHead(under([job({ id: 'only' })], 'Acme • 2019')).id).toBe('only');
  });

  it('takes a job on the uploaded resume, each once', () => {
    expect(jobHead(under([job({ onResume: 'gone' }), job({ id: 'now' })])).id).toBe('now');
    const twice = input(['EXPERIENCE', ...HEAD_LINES, ...HEAD_LINES], { career: career({ jobs: [job({ id: 'a' }), job({ id: 'b' })] }) });
    expect(blocks(twice).map((b) => 'id' in b && b.id)).toEqual(['a', 'b']);
  });

  it('needs the title and the employer', () => {
    for (const other of [job({}, { title: 'Engineer' }), job({}, { employer: 'Initech' })]) {
      expect(buildDocument(under([other]))).toEqual({ refused: { line: 2, text: 'Senior Engineer' } });
    }
  });

  it('prints nothing of a job the person removed, and nothing of one not on the uploaded resume', () => {
    const removed = job({ status: 'removed', lines: [line('Ran the old platform.'), line('Added to it.')], skills: ['Go'] });
    const fresh = job({ onResume: 'new', lines: [line('Only on LinkedIn.', { onResume: 'new' })] });
    const i = input(['EXPERIENCE', ...HEAD_LINES, 'Ran the old platform.', 'Key Accomplishments:', 'Tools: Go', 'PROJECTS', 'Open source:'], { career: career({ jobs: [removed, fresh] }) });
    // A heading ends the removed job: what follows it is printed.
    expect(texts(i)).toEqual(['Open source:']);
  });
});

describe('a job\'s lines', () => {
  const lines = [line('Built the ledger.', { id: 'a' }), line('Added in My career.', { source: 'you', onResume: undefined }), line('From LinkedIn.', { source: 'linkedin', onResume: 'new' }),
    line('Gone.', { status: 'removed' })];
  const skills = ['Node.js', 'React'];
  const next = job({ id: 'next', lines: [line('Kept the lights on.')] }, { title: 'Engineer' });
  const of = (text: string[], over: Partial<Job> = {}) =>
    input(['EXPERIENCE', ...HEAD_LINES, ...text], { career: career({ jobs: [job({ lines, skills, ...over }), next] }) });
  const NEXT = ['Engineer', HEAD_LINES[1], '• Kept the lights on.'];
  const added = ['Added in My career.', 'From LinkedIn.'];
  const meta = `${HEAD_LINES[0]} / ${HEAD_LINES[1]}`;
  const nextMeta = `Engineer / ${HEAD_LINES[1]}`;

  it('added lines print after the last bullet, before Key Technologies, in record order (I6)', () => {
    expect(texts(of(['Key Accomplishments:', '• Built the ledger.', 'Key Technologies: Node.js, React', ...NEXT]))).toEqual(
      [meta, 'Key Accomplishments:', 'Built the ledger.', ...added, 'Key Technologies: Node.js, React', nextMeta, 'Kept the lights on.']);
  });

  it('with no bullet, they print before the first label or skills line, else at the job\'s end', () => {
    expect(texts(of(['Built the ledger.', 'Key Accomplishments:', ...NEXT]))).toEqual([meta, 'Built the ledger.', ...added, 'Key Accomplishments:', nextMeta, 'Kept the lights on.']);
    expect(texts(of(['Built the ledger.', 'Key Technologies: Node.js, React', ...NEXT]))).toEqual(
      [meta, 'Built the ledger.', ...added, 'Key Technologies: Node.js, React', nextMeta, 'Kept the lights on.']);
    expect(texts(of(['Built the ledger.', ...NEXT]))).toEqual([meta, 'Built the ledger.', ...added, nextMeta, 'Kept the lights on.']);
  });

  it('prints the job\'s current skills from a line wrapped over the file\'s lines, keeping the label bold', () => {
    const emphasis = [[], [], [], [], [{ s: 'Key Technologies:', b: true as const }], []];
    const i = of(['Built the ledger.', 'Key Technologies: Node.js,', 'React.', ...NEXT], { lines: [lines[0]] });
    expect(blocks({ ...i, emphasis })[2]).toEqual({ kind: 'plain', text: 'Key Technologies: Node.js, React', runs: [{ s: 'Key Technologies:', b: true }], ids: [] });
    expect(buildDocument(of(['Key Technologies: Node.js', ...NEXT], { lines: [] }))).toEqual({ refused: { line: 4, text: 'Key Technologies: Node.js' } });
    // A job with no skills has no skills line: a bare label stays a label.
    expect(blocks(of(['Key Technologies:', ...NEXT], { lines: [], skills: [] }))[1]).toMatchObject({ kind: 'label' });
  });

  it('every in item of the record is printed, once', () => {
    const summary = [line('I build.'), line('Summary from LinkedIn.', { source: 'linkedin' }), line('Plain end.')];
    const lists = [line('Tools: many'), line('A list line from LinkedIn.', { source: 'linkedin' })];
    const jobs = [job({ lines }), next];
    const i = input(['SUMMARY', '• I build.', 'Plain end.', 'SKILLS', 'Tools: many', 'EXPERIENCE', ...HEAD_LINES, ...NEXT],
      { career: career({ summary, lists, jobs }) });
    const printed = blocks(i).flatMap((b) => ('ids' in b ? b.ids : []));
    const all = [...summary, ...lists, ...jobs.flatMap((j) => j.lines)].filter((x) => x.status === 'in');
    expect(printed).toEqual(expect.arrayContaining(all.map((x) => x.id)));
    expect(printed).toHaveLength(all.length);
    expect(texts(i).slice(0, 5)).toEqual(['I build.', 'Summary from LinkedIn.', 'Plain end.', 'Tools: many', 'A list line from LinkedIn.']);
  });

  it('refuses a record line with no place in the text rather than losing it', () => {
    const orphan = line('From LinkedIn only.', { source: 'linkedin' });
    for (const c of [career({ summary: [orphan] }), career({ jobs: [job({ lines: [orphan] })] })]) {
      expect(buildDocument(input(['EXPERIENCE'], { career: c }))).toEqual({ refused: { line: null, text: 'From LinkedIn only.' } });
    }
  });

  it('adds a list line to the first section that has bullets from the lists', () => {
    const lists = [line('Tools: many'), line('Led reviews.'), line('Ran demos.'), line('From LinkedIn.', { source: 'linkedin' })];
    // TOOLS has a bullet, but not one of the lists'.
    const summary = [line('I build.')];
    const d = doc(input(['TOOLS', 'Tools: many', '• I build.', 'SKILLS', '• Led reviews.', 'MORE', '• Ran demos.'], { career: career({ summary, lists }) }));
    expect(d.sections.map((s) => s.blocks.map((b) => 'text' in b && b.text))).toEqual([['Tools: many', 'I build.'], ['Led reviews.', 'From LinkedIn.'], ['Ran demos.']]);
  });

  it('places a line under its own job when two jobs cite the same words', () => {
    const one = job({ lines: [line('Shipped it.', { text: 'first' })] });
    const two = job({ lines: [line('Shipped it.', { text: 'second' })] }, { title: 'Engineer' });
    const i = input(['EXPERIENCE', ...HEAD_LINES, 'Shipped it.', 'Engineer', HEAD_LINES[1], 'Shipped it.'], { career: career({ jobs: [two, one] }) });
    expect(texts(i)).toEqual([meta, 'first', nextMeta, 'second']);
  });
});

describe('education', () => {
  const of = (education: Study[], text = ['2012 - 2016 BSc Computing', 'State University', 'Dean\'s list']) =>
    input(['EDUCATION', ...text], { career: career({ education }) });

  it('prints the original lines until edited, then the record', () => {
    expect(blocks(of([study({ id: 'e' })]))).toEqual([{
      kind: 'education', id: 'e', head: { title: 'BSc Computing', employer: 'State University', place: '', dates: '2012 - 2016' },
      lines: ['BSc Computing', 'State University', 'Dean\'s list'],
    }]);
    expect(blocks(of([study({ id: 'e', degree: 'Master of Science' })]))).toMatchObject([
      { head: { dates: '2016' }, lines: ['Master of Science', 'State University'] },
    ]);
  });

  it('takes one entry per year-led line, the one that fits whole first', () => {
    const two = [study({ id: 'msc', degree: 'MSc', year: '2018' }), study({ id: 'bsc' })];
    const i = of(two, ['2016 BSc Computing State University', '2018', 'MSc', 'State University']);
    expect(blocks(i).map((b) => ('lines' in b ? [b.id, b.lines] : null))).toEqual([['bsc', ['BSc Computing State University']], ['msc', ['MSc', 'State University']]]);
    const same = [study({ id: 'x', degree: 'Other', school: 'State University' }), study({ id: 'y' })];
    expect(blocks(of(same, ['2016 BSc Computing', 'State University'])).map((b) => 'id' in b && b.id)).toEqual(['y']);
  });

  it('ends at the next heading, and uses each entry once', () => {
    const lines = ['2016 BSc Computing', 'State University'];
    const d = doc(of([study({ id: 'x' }), study({ id: 'y' })], [...lines, ...lines, 'PROJECTS']));
    expect(d.sections.map((s) => [s.title, s.blocks.map((b) => 'id' in b && b.id)])).toEqual([['EDUCATION', ['x', 'y']], ['PROJECTS', []]]);
  });

  it('prints nothing of a removed entry, and refuses a year-led line the record does not know', () => {
    expect(blocks(of([study({ status: 'removed' })]))).toEqual([]);
    expect(buildDocument(of([study({ degree: 'Master', school: 'Elsewhere' })]))).toEqual({ refused: { line: 2, text: '2012 - 2016 BSc Computing' } });
    expect(buildDocument(of([study()], ['BSc Computing', 'State University']))).toEqual({ refused: { line: 2, text: 'BSc Computing' } });
  });
});

describe('pair tables', () => {
  const of = (second: string) => {
    // The added line prints as a bullet, which does not break the table.
    const lists = [line('Front-End: React'), line('Back-End: Node.js', { text: second }), line('From LinkedIn.', { source: 'linkedin' })];
    return blocks(input(['SKILLS', 'Front-End: React', 'Back-End: Node.js'], { career: career({ lists }) })).map((b) => b.kind);
  };

  it('a Label: section is a table until one line stops matching', () => {
    expect(of('Back-End: Node.js, Go')).toEqual(['pair', 'pair', 'bullet']);
    expect(of('Node.js and Go')).toEqual(['plain', 'plain', 'bullet']);
    expect(of(`${'A'.repeat(41)}: Go`)).toEqual(['plain', 'plain', 'bullet']);
    // A label line is no table row.
    expect(blocks(input(['SKILLS', 'Note: see:'])).map((b) => b.kind)).toEqual(['label']);
  });
});
