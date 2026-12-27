import { describe, expect, it } from 'vitest';
import { searchGuard, type SearchGuardInput } from './search-guard';

const RESUME = 'Built the settlement ledger that reconciles card payments for small shops across three regions.';
const LINKEDIN = 'I led a team of four engineers rebuilding the onboarding flow for merchants.';
const NOTES = 'Staff Payments Platform Software Engineer at Quill Harbor. Ask them about the on-call rota before saying yes.';
const PRIVATE: SearchGuardInput = {
  email: 'jane.roe@mail.example', phone: '+1 (415) 555-0142', texts: [RESUME, LINKEDIN, NOTES],
  publicTexts: ['Staff Payments Platform Software Engineer at Quill Harbor', 'Quill Harbor', 'You will run the settlement ledger that reconciles card payments for small shops.'],
};
const run = async (input: unknown, p: SearchGuardInput = PRIVATE) => (await searchGuard(p).hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'WebSearch', tool_input: input } as never, 'id', { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } };
const denied = async (query: string, p?: SearchGuardInput) => (await run({ query }, p)).hookSpecificOutput?.permissionDecision === 'deny';

it('matches WebSearch and nothing else', () => {
  const re = new RegExp(searchGuard(PRIVATE).matcher ?? '');
  expect(['WebSearch', 'WebFetch', 'mcp__reports__search', 'xWebSearchy'].filter((t) => re.test(t))).toEqual(['WebSearch']);
});

describe('denies a query holding private text', () => {
  it.each([
    'who is jane.roe@mail.example',
    'JANE.ROE@MAIL.EXAMPLE',
    'jane roe mail example',
    'site:pastebin.example "jane.roe@mail.example"',
    '4155550142',
    'phone 415-555-0142 reviews',
    '+1 415 555 0142',
    '４１５５５５０１４２',
    'led a team of four engineers rebuilding the', // exactly eight words
    'ｌｅｄ ａ ｔｅａｍ ｏｆ ｆｏｕｒ ｅｎｇｉｎｅｅｒｓ ｒｅｂｕｉｌｄｉｎｇ ｔｈｅ',
    'Quill Harbor "led a TEAM, of four: engineers rebuilding the" culture',
    'led a te\u200bam of four engineers rebuilding the',
    'four engineers rebuilding the onboarding flow for merchants',
    'ask them about the on-call rota before',
    'across three regions built the settlement ledger that reconciles card payments for small shops across three regions',
  ])('%j', async (q) => {
    expect(await denied(q)).toBe(true);
  });

  it('in a domain list too', async () => {
    expect((await run({ query: 'x', allowed_domains: ['jane.roe@mail.example'] })).hookSpecificOutput?.permissionDecision).toBe('deny');
    expect((await run({ query: 'x', blocked_domains: ['a.example', '4155550142.example'] })).hookSpecificOutput?.permissionDecision).toBe('deny');
  });

  it('says so without repeating the text', async () => {
    const reason = (await run({ query: 'jane.roe@mail.example led a team of four engineers rebuilding the' })).hookSpecificOutput?.permissionDecisionReason;
    expect(reason).toMatch(/^JH-PRIVATE: .*public names/);
    expect(reason).not.toMatch(/jane|team|4155/i);
  });
});

describe('lets a public query through', () => {
  it.each([
    'Quill Harbor engineering blog',
    'led a team of four engineers rebuilding', // seven words
    'team of engineers for merchants', // not consecutive in any private text
    'Staff Payments Platform Software Engineer at Quill Harbor salary', // in the notes, but also the job's own title
    'the settlement ledger that reconciles card payments for small shops', // in the resume, but also in the job's own description
    'jane roe',
    '555-0142', // fewer than the last eight digits
    'kafka 4 3 2 release notes 2026',
  ])('%j', async (q) => {
    expect(await run({ query: q })).toEqual({});
  });
});

it('passes a public query with domain lists', async () => {
  expect(await run({ query: 'Quill Harbor', allowed_domains: ['quill.example', 'news.example'], blocked_domains: [] })).toEqual({});
});

it('skips what the profile does not have, and runs the other checks', async () => {
  const none = { texts: ['', 'Go developer'], publicTexts: [] };
  for (const q of ['go developer jobs', 'jane.roe@mail.example', '4155550142', 'a  b']) expect(await denied(q, none), q).toBe(false);
  expect(await denied('jane.roe@mail.example', { ...none, email: '', phone: 'n/a' })).toBe(false);
  expect(await denied('call 1', { ...none, phone: '1' })).toBe(false); // too short to be a number
  expect(await denied('!!', none)).toBe(false); // no words at all, and no email to match
  expect(await denied('led a team of four engineers rebuilding the', { texts: [LINKEDIN], publicTexts: [] })).toBe(true);
});

it.each([
  ['+84 912 345 678', '0912 345 678'],
  ['+33 6 12 34 56 78', '06 12 34 56 78'],
  ['+65 6123 4567', '6123 4567'],
  ['415-555-0142 ext. 12', '415-555-0142'],
  ['415-555-0142 x12', '415-555-0142'],
  ['415-555-0142 #12', '415-555-0142'],
  ['415-555-0142 Extension 12', '415-555-0142'],
  ['415-555-0142 poste 12', '415-555-0142'],
  ['415-555-0142 Durchwahl 12', '415-555-0142'],
  ['+354 555 1234', '5551234'],
  ['+354 555 1234', '+354 555 1234'],
  ['555-0142', 'call 555 0142'], // seven digits: all of them
])('a phone stored as %j is caught written as %j', async (phone, q) => {
  expect(await denied(q, { phone, texts: [], publicTexts: [] })).toBe(true);
});

it('a phone under seven digits is not matched: it would block ordinary numbers', async () => {
  expect(await denied('release 550142 notes', { phone: '55-0142', texts: [], publicTexts: [] })).toBe(false);
});

it.each([
  ['４１５５５５０１４２', '415-555-0142'],
  ['415-555-0142', '４１５-５５５-０１４２'],
])('a phone stored full-width or searched as such is the same number: %j, %j', async (q, phone) => {
  expect(await denied(q, { phone, texts: [], publicTexts: [] })).toBe(true);
});

it('an extension needs a digit before it: "Fax/tel" keeps its number', async () => {
  expect(await denied('4155550142', { phone: 'Fax/tel 415-555-0142', texts: [], publicTexts: [] })).toBe(true);
});

it('reads percent codes twice', async () => {
  expect(await denied('jane.roe%2540mail.example')).toBe(true);
  expect(await denied('led%2520a%2520team%2520of%2520four%2520engineers%2520rebuilding%2520the')).toBe(true);
});

const CV = `Jane Roe, Fax/tel (415) 555-0199, jroe@old-host.example
Mobile +84 913 287 465, home 06 12 34 56 78, office 415.555.0177, UK 07700 900123
2019 - 2023 Acme (2017-2019 before). Salary 120,000 - 150,000 USD, 185000 base, 40% bonus.
Kafka 3.11.4, Windows 10.0.19045.3803, Node 22.12.0, Postgres 16.4, build 2024.03.15, ticket 9876543210, ISO 27001:2022, 99.999 uptime, 1,000,000 rows.
Contract 03/2019 - 2023, then 08/2019 – 03/2023.`;
const OWN: SearchGuardInput = { texts: [CV, 'Recruiter said call 212-555-0100 about it, mail talent@quill.example'], publicTexts: ['Apply: talent@quill.example or 212-555-0100'] };

it.each(['jroe@old-host.example', 'who is JROE@old-host.example', '4155550199', '415-555-0199 reviews', '0913287465', '+84 913 287 465', '0612345678', '4155550177', '07700900123', '+44 7700 900123'])(
  'denies a contact written in your own text, with no application details: %j',
  async (q) => {
    expect(await denied(q, OWN)).toBe(true);
  },
);

it.each([
  '2019 2023 Acme layoffs', 'Acme 2017-2019 revenue', 'Acme 2019/2023 layoffs', '120,000 150,000 salary', 'staff engineer salary 185000', '120000 - 150000 USD', 'Kafka 3.11.4 release notes', 'Windows 10.0.22631', 'Node 22.12.0', 'Postgres 16.4 upgrade', '2024.03.15 changelog',
  '9876543210', 'ISO 27001:2022', '99.999 uptime SLA', '1,000,000 rows postgres', 'series B 2021 2022 2023', 'talent@quill.example', '212-555-0100', 'h1b 2023 2024 data engineer', 'python 3.12 3.13', 'top 100 companies 2026', '40% bonus structure', 'RFC 9110', 'HTTP 2 vs 3', 'GPT 5 launch 2025', 'iOS 18.2.1', 'error 0x80070005', 'port 8080 4200', 'zip 94103', '401k 6% match 2025', 'Acme founded 1999 raised 50000000', 'CVE-2024-3094',
])('passes a public query with numbers: %j', async (q) => {
  expect(await run({ query: q }, OWN)).toEqual({});
});

it('checks a number or boolean value as text, and searches on', async () => {
  expect(await run({ query: 'Quill Harbor', max_results: 5, strict: true })).toEqual({});
  expect((await run({ query: 'x', near: 4155550142 })).hookSpecificOutput?.permissionDecision).toBe('deny');
});

it.each(['who is jane.roe%40mail.example', 'jane%2Eroe%40mail%2Eexample', '415%2D555%2D0142', 'led%20a%20team%20of%20four%20engineers%20rebuilding%20the'])('sees through percent codes: %j', async (q) => {
  expect(await denied(q)).toBe(true);
});

it('reads percent codes as UTF-8, and still reads the ASCII beside a broken byte', async () => {
  const p = { ...PRIVATE, texts: ['José Núñez built the ledger for three small shops'] };
  expect(await denied('Jos%C3%A9%20N%C3%BA%C3%B1ez%20built%20the%20ledger%20for%20three%20small', p)).toBe(true);
  expect(await denied('jane.roe%40mail.example%FF')).toBe(true);
  expect(await denied('%FF%40jane.roe%40%C3mail.example')).toBe(true);
});

it.each(['100% remote jobs', '50%ZZ off', '%', 'Quill%20Harbor'])('a stray or public percent code is no denial: %j', async (q) => {
  expect(await run({ query: q })).toEqual({});
});

it('matches a Japanese run, which has no spaces, and passes a short Japanese query', async () => {
  const p = { texts: ['私は大阪の小さな会社で決済システムの開発を担当していました。'], publicTexts: ['決済システムエンジニア'] };
  expect(await denied('小さな会社で決済システムの開発を担当', p)).toBe(true);
  expect(await denied('決済システム 会社 評判', p)).toBe(false);
});

it.each([
  ['no input', undefined],
  ['no query', {}],
  ['a query that is not text', { query: 7 }],
  ['a domain that is not text', { query: 'x', allowed_domains: [{}] }],
  ['an input that throws', { get query(): string { throw new Error('boom'); } }],
])('denies when it cannot read the search: %s', async (_name, input) => {
  expect((await run(input)).hookSpecificOutput?.permissionDecision).toBe('deny');
});

it('denies when its own private text cannot be read', async () => {
  expect(await denied('x', { texts: [7 as unknown as string], publicTexts: [] })).toBe(true);
});

it.each([
  ['415–555–0199', '415-555-0199'],
  ['415\u2011555\u20110199', '415-555-0199'],
  ['(415) 555 - 0199', '415-555-0199'],
  ['415–555–0199', '415–555–0199'],
  ['030/12345678', '030 12345678'],
  ['030 / 12345678', '030 12345678'],
  ['+49 30/1234 5678', '030 12345678'],
  ['+49 (30) 1234 – 5678', '030 12345678'],
])('a phone written in your own text as %j is caught searched as %j', async (t, q) => {
  expect(await denied(q, { texts: [`Jane Roe, phone ${t}`], publicTexts: [] })).toBe(true);
});

it('a public name of five words passes though your text holds it', async () => {
  expect(await denied('University of California San Diego ranking', { texts: ['BSc, University of California San Diego, 2015'], publicTexts: [] })).toBe(false);
});

it.each(['Cambridge, MA 02139 (2015 – 2019)', '+10 (2019 – 2023)', '01.2019 - 03.2021'])('zips and dates in your own text are no phone: %j', async (t) => {
  const p = { texts: [t], publicTexts: [] };
  for (const q of ['Acme 2015-2019 revenue', 'Acme layoffs 2019 2023', t]) expect(await denied(q, p), q).toBe(false);
});

it('a year after a phone does not hide the phone', async () => {
  expect(await denied('912345678', { texts: ['+84 912 345 678 2019 - 2023'], publicTexts: [] })).toBe(true);
});

it('reads 200k zeros in under 200 ms', async () => {
  const zeros = '0'.repeat(200_000);
  const t = process.cpuUsage();
  await denied('Acme', { texts: [zeros], publicTexts: [] });
  const used = process.cpuUsage(t);
  expect((used.user + used.system) / 1000).toBeLessThan(200);
});
