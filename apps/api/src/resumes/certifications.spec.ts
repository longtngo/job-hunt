import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { emptyCareer, type Block, type Career, type Cert, type Head, type Job, type Line, type ResumeDoc, type Study, type WordingChange, type WordingDraft } from '@jh/shared';
import mammoth from 'mammoth';
import { describe, expect, it } from 'vitest';
import { sourceText } from '../career/text';
import { arrange } from './job-document';
import { buildDocument } from './document';
import { askInput } from './job-ask';
import { jobPromptInput } from './job-proposal';
import { render } from './print';
import { toWord } from './word';
import { buildContext } from './wording-check';
import { printedLines } from './wording-lines';

/** Backlog 298: certifications print on the resume. The first rule is that with none of status `in` nothing moves. */

/** The bytes of one file inside a zip, as text: the central directory, then the local header's own name and extra lengths. */
function inside(buf: Buffer, name: string): string {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const hit = buf.toString('utf8', at + 46, at + 46 + nameLen) === name;
    at += 46 + nameLen + extra + comment;
    if (!hit) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    return (method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
  }
  throw new Error(`${name} is not in the file`);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** docx gives every hyperlink a random relationship id, whose suffix can hold `-` and `_`, so the file is put back in
 * document order before it is hashed. Without `-` and `_` the suffix survives and the hash moves between runs. */
const stable = (xml: string) => { let n = 0; return xml.replace(/rId[A-Za-z0-9_-]+/g, () => `rId${n++}`); };

describe('with no certification of status in, nothing moves (backlog 298)', () => {
  // print.spec.ts's fixture, as it stands there.
  const head: Head = { title: 'Engineer', employer: 'Acme', place: 'Springfield', dates: '2024' };
  const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
  const printed: ResumeDoc = { v: 1, sections: [{ title: 'EXPERIENCE', blocks: [
    { kind: 'job', id: 'j1', head, lines: ['Engineer', 'Acme • 2024'] },
    { kind: 'bullet', text: 'Cut costs by half', runs: [{ s: 'costs', b: true }, { s: 'half', i: true }], ids: ['c1'] },
    { kind: 'plain', text: 'Plain words', runs: [{ s: 'Plain', b: true, i: true }], ids: ['c2', 'c3'] },
    { kind: 'label', text: 'Key Accomplishments:', runs: [], ids: [] },
    { kind: 'plain', text: 'Key Technologies: Go', runs: [], ids: [] },
    { kind: 'pair', text: 'Languages: Go: the language', runs: [], ids: ['c4'] },
    { kind: 'pair', text: 'Tools: Git', runs: [], ids: ['c5'] },
    { kind: 'education', id: 'e1', head: { ...head, dates: '2016' }, lines: ['BSc', 'State University'] },
  ] }] };

  // word.spec.ts's fixture, as it stands there.
  const whead: Head = { title: 'Engineer', employer: 'Initech', place: '', dates: '' };
  const t = (kind: 'bullet' | 'plain' | 'label' | 'pair', s: string, more: object = {}): Block => ({ kind, text: s, runs: [], ids: ['x'], ...more });
  const worded: ResumeDoc = { v: 1, sections: [
    { title: 'SUMMARY', blocks: [t('plain', 'I build <web> services & tools.')] },
    { title: 'EXPERIENCE', blocks: [
      { kind: 'job', id: 'j1', head: whead, lines: ['Engineer', 'Initech • Feb 2021 - May 2024'] },
      t('label', 'Highlights:'),
      t('bullet', 'Cut the cut time by half.', { runs: [{ s: 'cut', b: true }, { s: 'half', i: true }] }),
      t('bullet', 'Non\u2011breaking and soft\u00ADhyphen.\u0000\u000B'),
      t('plain', 'Key tools: Go', { ids: [], runs: [{ s: 'Key tools:', b: true }] }),
    ] },
    { title: 'SKILLS', blocks: [t('pair', 'Databases: Postgres, Redis'), t('pair', 'Languages and every other long label there is: Go')] },
    { title: 'EDUCATION', blocks: [{ kind: 'education', id: 'e1', head: { ...whead, dates: '2011' }, lines: ['BSc', 'City College'] }, { kind: 'education', id: 'e2', head: { ...whead, dates: '2009' }, lines: ['Diploma'] }] },
  ] };

  it('the html and its hash are what they were', () => {
    const r = render(printed, contact);
    expect(r.hash).toBe('cd0897e4df027e85af93f74666362da588ba997e5ff5884334303a38b4499f05');
    expect(sha(r.text)).toBe('e371e9f31e93264de6f5b51997af5fa7fc74931a903913afe886df7340eb27e1');
  });

  it('the Word file holds the same words, and its document.xml is what it was', async () => {
    const page = render(worded, contact);
    expect(page.hash).toBe('0f097754aeab8aece4d276fc04cdde029f0f4b421c6112d7ed2b8698478e951a');
    expect(sha(stable(inside(await toWord(worded, page.contact), 'word/document.xml')))).toBe('8b15a427fe6146a3bc799a57397be8018bda9538347bf18cfcf89583a601feb2');
  });

  it('a record with none builds the document it always did', () => {
    const n = { id: 0 };
    const line = (src: string, over: Partial<Line> = {}): Line => ({ id: `c${++n.id}`, source: 'resume', status: 'in', onResume: 'yes', src, text: src, ...over });
    const job = (): Job => ({ id: `j${++n.id}`, source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { title: 'Senior Engineer', employer: 'Acme', place: 'Full Remote', dates: 'Feb 2021 - May 2024' } }, picks: {}, lines: [], skills: [] });
    const study = (): Study => ({ id: `e${++n.id}`, source: 'resume', status: 'in', onResume: 'yes', degree: 'BSc Computing', school: 'State University', year: '2016' });
    const career: Career = { ...emptyCareer(), summary: [line('I build web services.')], lists: [line('Cut costs by half')], jobs: [job()], education: [study()] };
    const text = ['Alex Doe', 'Springfield • 555-0100 • alex@example.com', 'SUMMARY', 'I build web services.', 'EXPERIENCE', 'Senior Engineer', 'Acme • Full Remote • Feb 2021 - May 2024', '• Cut costs by half', 'EDUCATION', '2012 - 2016 BSc Computing', 'State University'];
    const out = buildDocument({ text: text.join('\n'), career, emphasis: null, person: { fullName: 'Alex Doe', email: 'alex@example.com', phone: '555-0100' }, city: 'Springfield' });
    expect(out).toEqual({ doc: { v: 1, sections: [
      { title: 'SUMMARY', blocks: [{ kind: 'plain', text: 'I build web services.', runs: [], ids: ['c1'] }] },
      { title: 'EXPERIENCE', blocks: [
        { kind: 'job', id: 'j3', head: { title: 'Senior Engineer', employer: 'Acme', place: 'Full Remote', dates: 'Feb 2021 - May 2024' }, lines: ['Senior Engineer', 'Acme • Full Remote • Feb 2021 - May 2024'] },
        { kind: 'bullet', text: 'Cut costs by half', runs: [], ids: ['c2'] },
      ] },
      { title: 'EDUCATION', blocks: [{ kind: 'education', id: 'e4', head: { title: 'BSc Computing', employer: 'State University', place: '', dates: '2012 - 2016' }, lines: ['BSc Computing', 'State University'] }] },
    ] } });
  });
});

describe('a certification prints (backlog 298)', () => {
  const person = { fullName: 'Alex Doe', email: 'alex@example.com', phone: '555-0100' };
  const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
  const HEADER = ['Alex Doe', 'Springfield • 555-0100 • alex@example.com'];
  const SUMMARY = [...HEADER, 'SUMMARY', 'I build web services.'];
  const WITH_EDU = [...SUMMARY, 'EDUCATION', '2012 - 2016 BSc Computing', 'State University'];
  /** Fresh ids per test, so an expectation reads as it is. */
  const mk = () => {
    let n = 0;
    return {
      line: (src: string): Line => ({ id: `c${++n}`, source: 'resume', status: 'in', onResume: 'yes', src, text: src }),
      cert: (over: Partial<Cert> = {}): Cert => ({ id: `x${++n}`, source: 'you', status: 'in', name: 'AWS Certified Solutions Architect', issuer: 'Amazon Web Services', year: '2023', ...over }),
      study: (): Study => ({ id: `e${++n}`, source: 'resume', status: 'in', onResume: 'yes', degree: 'BSc Computing', school: 'State University', year: '2016' }),
    };
  };
  const build = (lines: string[], career: Career) => buildDocument({ text: lines.join('\n'), career, emphasis: null, person, city: 'Springfield' });
  /** The document, or a failure that names itself: no test below should quietly pass on a refusal. */
  const docOf = (lines: string[], career: Career) => {
    const out = build(lines, career);
    if ('refused' in out) throw new Error(`the build refused ${JSON.stringify(out)}`);
    return out.doc;
  };
  const shown = (c: Cert): Block => ({
    kind: 'certification', id: c.id,
    head: { title: c.name, employer: c.issuer, place: '', dates: c.year },
    lines: [c.issuer ? `${c.name}, ${c.issuer}` : c.name],
  });

  it('prints one after Education, in the letter case the headings use', () => {
    const m = mk();
    const summary = m.line('I build web services.');
    const education = m.study();
    const c = m.cert();
    expect(docOf(WITH_EDU, { ...emptyCareer(), summary: [summary], education: [education], certifications: [c] })).toEqual({ v: 1, sections: [
      { title: 'SUMMARY', blocks: [{ kind: 'plain', text: 'I build web services.', runs: [], ids: ['c1'] }] },
      { title: 'EDUCATION', blocks: [{ kind: 'education', id: 'e2', head: { title: 'BSc Computing', employer: 'State University', place: '', dates: '2012 - 2016' }, lines: ['BSc Computing', 'State University'] }] },
      { title: 'CERTIFICATIONS', blocks: [shown(c)] },
    ] });
  });

  it('prints three in the order the record holds them', () => {
    const m = mk();
    const [a, b, c] = [m.cert({ name: 'AWS Certified Solutions Architect' }), m.cert({ name: 'CompTIA Security+', issuer: 'CompTIA', year: '2022' }), m.cert({ name: 'Microsoft Certified: Azure Administrator', issuer: '', year: '' })];
    const sections = docOf(WITH_EDU, { ...emptyCareer(), summary: [m.line('I build web services.')], education: [m.study()], certifications: [a, b, c] }).sections;
    expect(sections.map((s) => s.title)).toEqual(['SUMMARY', 'EDUCATION', 'CERTIFICATIONS']);
    expect(sections[2].blocks).toEqual([shown(a), shown(b), shown(c)]);
  });

  it.each([
    ['no issuer', { issuer: '' }, { employer: '', dates: '2023' }, ['AWS Certified Solutions Architect']],
    ['no year', { year: '' }, { employer: 'Amazon Web Services', dates: '' }, ['AWS Certified Solutions Architect, Amazon Web Services']],
    ['neither', { issuer: '', year: '' }, { employer: '', dates: '' }, ['AWS Certified Solutions Architect']],
  ] as const)('one with %s leaves no stray comma or gap', (_n, over, head, lines) => {
    const m = mk();
    const summary = m.line('I build web services.');
    const education = m.study();
    const c = m.cert(over);
    const sections = docOf(WITH_EDU, { ...emptyCareer(), summary: [summary], education: [education], certifications: [c] }).sections;
    expect(sections[2].blocks).toEqual([{ kind: 'certification', id: c.id, head: { title: 'AWS Certified Solutions Architect', place: '', ...head }, lines: [...lines] }]);
  });

  it.each(['ask', 'out', 'removed'] as const)('one %s is not printed, and makes no section', (status) => {
    const m = mk();
    const sections = docOf(WITH_EDU, { ...emptyCareer(), summary: [m.line('I build web services.')], education: [m.study()], certifications: [m.cert({ status })] }).sections;
    expect(sections.map((s) => s.title)).toEqual(['SUMMARY', 'EDUCATION']);
  });

  it('with no Education section it goes at the end, and takes the case of the heading before it', () => {
    const m = mk();
    const caps = docOf(SUMMARY, { ...emptyCareer(), summary: [m.line('I build web services.')], certifications: [m.cert()] }).sections;
    expect(caps.map((s) => s.title)).toEqual(['SUMMARY', 'CERTIFICATIONS']);
    const mixed = docOf([...HEADER, 'Summary', 'I build web services.'], { ...emptyCareer(), summary: [m.line('I build web services.')], certifications: [m.cert()] }).sections;
    expect(mixed.map((s) => s.title)).toEqual(['Summary', 'Certifications']);
  });

  it('prints inside the upload\'s own certifications section, where its line stands', () => {
    const m = mk();
    const c = m.cert();
    expect(docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [c] })).toEqual({ v: 1, sections: [{ title: 'CERTIFICATIONS', blocks: [shown(c)] }] });
  });

  // The reading left the upload's line unplaced, or filed it under Summary, and My career holds the certification: the
  // line is the certification's name, and it prints once, as the certification (backlog 298).
  it('prints once when the reading left the line unplaced', () => {
    const m = mk();
    const c = m.cert();
    const sections = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [c], unplaced: [m.line('AWS Certified Solutions Architect')] }).sections;
    expect(sections).toHaveLength(1);
    expect(sections[0].blocks).toEqual([shown(c)]);
  });

  it('prints once when the reading filed the line under Summary', () => {
    const m = mk();
    const c = m.cert();
    const sections = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), summary: [m.line('AWS Certified Solutions Architect')], certifications: [c] }).sections;
    expect(sections).toHaveLength(1);
    expect(sections[0].blocks).toEqual([shown(c)]);
  });

  // The control for both: with no certification of the record the line is a line, as today.
  it('a line the reading left unplaced prints as a line, with no certification of the record', () => {
    const m = mk();
    const l = m.line('AWS Certified Solutions Architect');
    const blocks = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), unplaced: [l] }).sections[0].blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: 'plain', text: 'AWS Certified Solutions Architect', ids: [l.id] });
  });

  it('a name over two lines is one certification', () => {
    const m = mk();
    const c = m.cert();
    const sections = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified', 'Solutions Architect'], { ...emptyCareer(), certifications: [c] }).sections;
    expect(sections).toHaveLength(1);
    expect(sections[0].blocks).toEqual([shown(c)]);
  });

  it('the ones its lines never name follow the last one of that section, and no second section is made', () => {
    const m = mk();
    const [a, b] = [m.cert(), m.cert({ name: 'CompTIA Security+', issuer: 'CompTIA', year: '2022' })];
    const sections = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [a, b] }).sections;
    expect(sections.map((s) => s.title)).toEqual(['CERTIFICATIONS']);
    expect(sections[0].blocks).toEqual([shown(a), shown(b)]);
  });

  it('a heading that says licenses is that section too', () => {
    const m = mk();
    const sections = docOf([...HEADER, 'LICENSES & CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [m.cert()] }).sections;
    expect(sections.map((s) => s.title)).toEqual(['LICENSES & CERTIFICATIONS']);
  });

  it('a line there that matches nothing is refused, as today', () => {
    const m = mk();
    expect(build([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect', 'Some other line'], { ...emptyCareer(), certifications: [m.cert()] }))
      .toEqual({ refused: { line: 5, text: 'Some other line' } });
  });

  // Backlog 298: a certification the person left out of the record is still taken out of the upload's section, as an
  // education the person left out is. Its line matches no other certification, so before this the whole build refused.
  it('a certification left out of the record is taken from the section, not printed, and the others still print', () => {
    const m = mk();
    const [out, on] = [m.cert({ status: 'out' }), m.cert({ name: 'CompTIA Security+', issuer: 'CompTIA', year: '2022' })];
    const sections = docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [out, on] }).sections;
    expect(sections.map((s) => s.title)).toEqual(['CERTIFICATIONS']);
    expect(sections[0].blocks).toEqual([shown(on)]);
  });

  it('the section\'s only one, left out, leaves a heading with nothing under it', () => {
    const m = mk();
    expect(docOf([...HEADER, 'CERTIFICATIONS', 'AWS Certified Solutions Architect'], { ...emptyCareer(), certifications: [m.cert({ status: 'out' })] }))
      .toEqual({ v: 1, sections: [{ title: 'CERTIFICATIONS', blocks: [] }] });
  });

  // The control for that: what the builder already does with an education whose only entry is left out. Green before
  // and after the fix, so the certification arm above is not passing on the education's account.
  it('an education left out of the record leaves its heading with nothing under it, as today', () => {
    const m = mk();
    expect(docOf([...HEADER, 'EDUCATION', '2012 - 2016 BSc Computing', 'State University'], { ...emptyCareer(), education: [{ ...m.study(), status: 'out' as const }] }))
      .toEqual({ v: 1, sections: [{ title: 'EDUCATION', blocks: [] }] });
  });

  // The arm that exercises the section guard itself: the name is no record line either, so nothing else takes it and
  // the build refuses it. Without the guard the certification block is made inside Summary and nothing is refused.
  it('a certification name outside such a section is refused, as any other line that matches nothing is', () => {
    const m = mk();
    const name = 'AWS Certified Solutions Architect';
    expect(build([...HEADER, 'SUMMARY', name], { ...emptyCareer(), summary: [m.line('I build web services.')], certifications: [m.cert({ name })] }))
      .toEqual({ refused: { line: 4, text: name } });
  });

  it('never matches a certification outside such a section', () => {
    const m = mk();
    const name = 'AWS Certified Solutions Architect';
    const line = m.line(name);
    const c = m.cert();
    const sections = docOf([...HEADER, 'SUMMARY', name], { ...emptyCareer(), summary: [line], certifications: [c] }).sections;
    // The upload's line prints as the record's line, and the certification still prints in its own section.
    expect(sections).toEqual([
      { title: 'SUMMARY', blocks: [{ kind: 'plain', text: name, runs: [], ids: [line.id] }] },
      { title: 'CERTIFICATIONS', blocks: [shown(c)] },
    ]);
  });

  it('a name with &, < and an accent prints escaped, and the text holds it', () => {
    const m = mk();
    const c = m.cert({ name: 'AWS & <Cloud> Practitioner é', issuer: 'Acme & Co' });
    const r = render(docOf(WITH_EDU, { ...emptyCareer(), summary: [m.line('I build web services.')], education: [m.study()], certifications: [c] }), contact);
    const body = r.html.slice(r.html.indexOf('<body>') + 6, r.html.indexOf('</body>'));
    expect(body).toContain('<h2>CERTIFICATIONS</h2><table class="edu"><tr><td class="yr">2023</td><td><div><b>AWS &amp; &lt;Cloud&gt; Practitioner é</b>, Acme &amp; Co</div></td></tr></table>');
    expect(r.lines.filter((l) => l.where === c.id).map((l) => l.text)).toEqual(['2023', 'AWS & <Cloud> Practitioner é, Acme & Co']);
  });

  it('prints as Education does: the year in the left column, the name bold and the issuer after it', () => {
    const m = mk();
    const summary = m.line('I build web services.');
    const education = m.study();
    const c = m.cert();
    const r = render(docOf(WITH_EDU, { ...emptyCareer(), summary: [summary], education: [education], certifications: [c] }), contact);
    const body = r.html.slice(r.html.indexOf('<body>') + 6, r.html.indexOf('</body>'));
    expect(body).toContain('<table class="edu"><tr><td class="yr">2023</td><td><div><b>AWS Certified Solutions Architect</b>, Amazon Web Services</div></td></tr></table>');
    expect(r.lines.filter((l) => l.where === c.id).map((l) => l.text)).toEqual(['2023', 'AWS Certified Solutions Architect, Amazon Web Services']);
  });

  it('gives no year line when there is no year, so the PDF check holds every string', () => {
    const m = mk();
    const summary = m.line('I build web services.');
    const education = m.study();
    const c = m.cert({ year: '' });
    const r = render(docOf(WITH_EDU, { ...emptyCareer(), summary: [summary], education: [education], certifications: [c] }), contact);
    expect(r.lines.filter((l) => l.where === c.id).map((l) => l.text)).toEqual(['AWS Certified Solutions Architect, Amazon Web Services']);
    expect(r.html).toContain('<td class="yr"></td>');
    expect(r.text).toBe(r.lines.map((l) => l.text).join(' '));
  });

  it('the Word file reads as the PDF does, with the name bold and the issuer after it', async () => {
    const m = mk();
    const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
    for (const year of ['2023', '']) {
      const doc = docOf(WITH_EDU, { ...emptyCareer(), summary: [m.line('I build web services.')], education: [m.study()], certifications: [m.cert({ year })] });
      const page = render(doc, contact);
      const buffer = await toWord(doc, page.contact);
      expect(flat((await mammoth.extractRawText({ buffer })).value), year).toBe(flat(page.text));
      expect((await mammoth.convertToHtml({ buffer })).value).toContain('<strong>AWS Certified Solutions Architect</strong>, Amazon Web Services');
    }
  });

  it('a job\'s resume keeps them: no change can take one out or move one', () => {
    const m = mk();
    const summary = m.line('I build web services.');
    const education = m.study();
    const c = m.cert();
    const career = { ...emptyCareer(), summary: [summary], education: [education], certifications: [c] };
    const doc = docOf(WITH_EDU, career);
    const gone: WordingChange = { id: 'w1', lineId: summary.id, job: null, kind: 'out', terms: [], plus: [], old: 'I build web services.', ai: '', text: '', reason: '', checked: null, status: 'new' };
    const out = arrange(doc, [gone], { w1: summary.id }, career);
    expect(out.doc.sections.map((s) => s.title)).toEqual(['EDUCATION', 'CERTIFICATIONS']);
    expect(out.doc.sections[1].blocks).toEqual([shown(c)]);
  });

  it('the AI never sees one: not in Make, not in Ask for a change', () => {
    const m = mk();
    const name = 'Zephyr Certified Something';
    const career = { ...emptyCareer(), summary: [m.line('I build web services.')], certifications: [m.cert({ name })] };
    const doc = docOf(SUMMARY, career);
    expect(printedLines(doc, career).map((l) => l.id)).not.toContain(name);
    const ctx = buildContext(doc, career, [], []);
    const source = sourceText('', 'resume', person);
    const terms = { worded: [], held: [], missing: [] };
    const base = jobPromptInput({ post: 'A post', match: null, career, ctx, terms, source, city: 'Springfield' });
    expect(JSON.stringify(base)).not.toContain(name);
    const draft: WordingDraft = { terms: [], changes: [], missing: [], jobs: 0, removed: 0 };
    const ask = askInput({ request: 'Shorten it', base, draft, made: { doc, record: career, ids: {} }, source, city: 'Springfield' });
    expect(JSON.stringify(ask)).not.toContain(name);
  });
});