import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, ResumeDoc } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { chromium, type Browser } from 'playwright';
import { fontsFolder, PrintFailed, printPdf, render } from './print';

const contact = { fullName: 'Alex Doe', city: 'Springfield', phone: '555-0100', email: 'alex@example.com' };
const head = { title: 'Engineer', employer: 'Acme', place: 'Springfield', dates: '2024' };
const docOf = (...blocks: Block[]): ResumeDoc => ({ v: 1, sections: [{ title: 'EXPERIENCE', blocks }] });
const bullet = (text: string, runs: { s: string; b?: true; i?: true }[] = []): Block => ({ kind: 'bullet', text, runs, ids: ['c1'] });
const docWith = (text: string) => docOf(bullet(text));

it('prints contact from the profile, escaped, and the CSP meta (I8, I11)', () => {
  const r = render(docWith(`<script>x()</script> & <img src=http://127.0.0.1:9/a> "q" 'a'`), contact);
  expect(r.html).toContain('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; font-src data:">');
  expect(r.html).not.toMatch(/<script>|<img /);
  expect(r.html).toContain('&lt;script&gt;x()&lt;/script&gt; &amp; &lt;img src=http://127.0.0.1:9/a&gt; &quot;q&quot; &#39;a&#39;');
  expect(r.text).toContain('Alex Doe Springfield 555-0100 • alex@example.com EXPERIENCE <script>');
  expect(r.header).toBe('Alex Doe 555-0100 • alex@example.com');
});

it('prints each block kind in its markup and lists every printed line with its record', () => {
  const r = render(docOf(
    { kind: 'job', id: 'j1', head, lines: ['Engineer', 'Acme • 2024'] },
    bullet('Cut costs by half', [{ s: 'costs', b: true }, { s: 'half', i: true }]),
    { kind: 'plain', text: 'Plain words', runs: [{ s: 'Plain', b: true, i: true }], ids: ['c2', 'c3'] },
    { kind: 'label', text: 'Key Accomplishments:', runs: [], ids: [] },
    { kind: 'plain', text: 'Key Technologies: Go', runs: [], ids: [] },
    { kind: 'pair', text: 'Languages: Go: the language', runs: [], ids: ['c4'] },
    { kind: 'pair', text: 'Tools: Git', runs: [], ids: ['c5'] },
    { kind: 'education', id: 'e1', head: { ...head, dates: '2016' }, lines: ['BSc', 'State University'] },
  ), contact);
  const body = r.html.slice(r.html.indexOf('<body>') + 6, r.html.indexOf('</body>'));
  expect(body).toBe(
    '<h1>Alex Doe</h1><div class="contact"><span>Springfield</span><span>555-0100 • <a href="mailto:alex@example.com">alex@example.com</a></span></div><h2>EXPERIENCE</h2>' +
    '<div class="job"><p class="title">Engineer</p><p class="meta">Acme • 2024</p></div>' +
    '<p class="li">Cut <b>costs</b> by <i>half</i></p>' +
    '<p><b><i>Plain</i></b> words</p>' +
    '<p class="label">Key Accomplishments:</p><p class="label">Key Technologies: Go</p>' +
    '<table class="pair"><tr><th>Languages:</th><td>Go: the language</td></tr><tr><th>Tools:</th><td>Git</td></tr></table>' +
    '<table class="edu"><tr><td class="yr">2016</td><td><div><b>BSc</b></div><div>State University</div></td></tr></table>',
  );
  expect(r.lines.slice(3).map((l) => `${l.where}|${l.text}`)).toEqual([
    'heading|EXPERIENCE', 'j1|Engineer', 'j1|Acme • 2024', 'c1|Cut costs by half', 'c2,c3|Plain words',
    'heading|Key Accomplishments:', 'heading|Key Technologies: Go', 'c4|Languages: Go: the language', 'c5|Tools: Git',
    'e1|2016', 'e1|BSc', 'e1|State University',
  ]);
  expect(r.lines.slice(0, 3).map((l) => l.where)).toEqual(['contact', 'contact', 'contact']);
  expect(r.text).toBe(r.lines.map((l) => l.text).join(' '));
});

it('each run marks its own occurrence, in order; a run no longer in the text marks nothing', () => {
  const r = render(docOf(bullet('go and go on', [{ s: 'go', b: true }, { s: 'gone', b: true }, { s: 'go', i: true }])), contact);
  expect(r.html).toContain('<p class="li"><b>go</b> and <i>go</i> on</p>');
});

it('a pair without ": " prints whole, as a plain line between the tables', () => {
  const pair = (text: string): Block => ({ kind: 'pair', text, runs: [], ids: ['c1'] });
  const r = render(docOf(pair('A: one'), pair('Lost label'), pair('B: two')), contact);
  expect(r.html).toContain(
    '<table class="pair"><tr><th>A:</th><td>one</td></tr></table><p>Lost label</p><table class="pair"><tr><th>B:</th><td>two</td></tr></table>',
  );
});

it('the email is a navy underlined mailto link in the contact line only', () => {
  const r = render(docWith('x'), { ...contact, email: ' -alex.o+cv_1@mail.example.co ' });
  expect(r.html).toContain('<a href="mailto:-alex.o+cv_1@mail.example.co">-alex.o+cv_1@mail.example.co</a>');
  expect(r.html).toContain('.contact a{color:#000080;text-decoration:underline}');
  expect(r.html.match(/<a /g)).toHaveLength(1);
  expect(r.header).toBe('Alex Doe 555-0100 • -alex.o+cv_1@mail.example.co');
});

it('anything but a plain address prints as escaped text with no link', () => {
  for (const email of [
    'a"b@example.com', 'a<b@example.com', 'a b@example.com', 'a\nb@example.com', "a'b@example.com", 'a$b@example.com', 'a|b@example.com',
    'a[b@example.com', 'a*b@example.com', 'a%41@example.com', 'a@example.com?bcc=x@example.com', 'x a@example.com', 'a@example.com x', 'a@localhost', 'alex',
  ]) {
    const r = render(docWith('x'), { ...contact, phone: null, email });
    expect(r.html, email).not.toContain('<a ');
    expect(r.html, email).toContain(`<span>${email.replace('\n', ' ').replace('"', '&quot;').replace('<', '&lt;').replace("'", '&#39;')}</span>`);
  }
});

it('a hostile name stays inside its CSS string and on one line', () => {
  const r = render(docWith('x'), { ...contact, fullName: "-Alex O'Doe \\ </style>\n$& |[*" });
  expect(r.html.split('</style>').length).toBe(2);
  expect(r.html).toContain("content:'-Alex O\\'Doe \\\\ \\3C /style> $& |[*'");
  expect(r.html).toContain('<h1>-Alex O&#39;Doe \\ &lt;/style&gt; $&amp; |[*</h1>');
});

it('no name: no h1, no running header, empty header string', () => {
  const r = render(docWith('x'), { ...contact, fullName: null });
  expect(r.html).not.toContain('<h1>');
  expect(r.html).not.toContain('@top-');
  expect(r.header).toBe('');
  expect(r.text.startsWith('Springfield 555-0100')).toBe(true);
});

it('an omitted contact part drops its separator', () => {
  const r = render(docWith('x'), { fullName: 'Alex Doe', city: null, phone: null, email: 'alex@example.com' });
  expect(r.html).toContain('<div class="contact"><span><a href="mailto:alex@example.com">alex@example.com</a></span></div>');
  expect(r.header).toBe('Alex Doe alex@example.com');
  expect(r.text.startsWith('Alex Doe alex@example.com EXPERIENCE')).toBe(true);
});

it('U+2010 and U+2011 print as U+002D, in the HTML, the text and a run', () => {
  const doc = docOf(bullet('a\u2010b and c\u2011d', [{ s: 'c\u2011d', b: true }]));
  doc.sections[0].title = 'ON\u2011CALL';
  const r = render(doc, { ...contact, fullName: 'Alex\u2011Doe' });
  expect(r.html).not.toMatch(/[\u2010\u2011]/);
  expect(r.html).toContain('a-b and <b>c-d</b>');
  expect(r.text).toContain('ON-CALL a-b and c-d');
  expect(r.header.startsWith('Alex-Doe')).toBe(true);
});

it('the same document and contact give the same hash; a phone change another', () => {
  const hash = render(docWith('x'), contact).hash;
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(render(docWith('x'), contact).hash).toBe(hash);
  expect(render(docWith('x'), { ...contact, phone: '555-0101' }).hash).not.toBe(hash);
});

it('finds the fonts folder from the source tree', () => expect(existsSync(join(fontsFolder(), 'Carlito-Regular.ttf'))).toBe(true));

it('a print that fails names its stage, logs the error name only and closes the browser', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const launch = vi.spyOn(chromium, 'launch');
  try {
    for (const stage of ['launch', 'content', 'pdf'] as const) {
      const at = (s: string) => async () => {
        if (s === stage) throw new TypeError('Alex Doe said');
      };
      const close = vi.fn();
      const page = { route: vi.fn(), setContent: at('content'), pdf: at('pdf') };
      const browser = { newContext: async () => ({ newPage: async () => page }), close };
      launch.mockImplementationOnce(async () => (await at('launch')(), browser as unknown as Browser));
      const failed = await printPdf('<p>x</p>').catch((e: unknown) => e);
      expect(failed).toBeInstanceOf(PrintFailed);
      expect((failed as PrintFailed).stage).toBe(stage);
      expect(close).toHaveBeenCalledTimes(stage === 'launch' ? 0 : 1);
      // The launch gets the print's bound from Playwright itself.
      expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ timeout: 30_000 }));
      expect(warn.mock.lastCall?.[0]).toEqual({ event: 'resume-print', stage, error: 'TypeError', ms: expect.any(Number) });
    }
  } finally {
    vi.restoreAllMocks();
  }
});

it('a Chrome that started but cannot set up its page did not fail to start', async () => {
  const launch = vi.spyOn(chromium, 'launch');
  try {
    const browser = { newContext: async () => Promise.reject(new TypeError('no context')), close: vi.fn() };
    launch.mockResolvedValueOnce(browser as unknown as Browser);
    await expect(printPdf('<p>x</p>')).rejects.toMatchObject({ stage: 'content' });
  } finally {
    vi.restoreAllMocks();
  }
});

it('a print that hangs ends at its bound, names the stage and closes the browser', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const launch = vi.spyOn(chromium, 'launch');
  try {
    for (const stage of ['launch', 'content', 'pdf'] as const) {
      const at = (s: string) => () => (s === stage ? new Promise<never>(() => undefined) : Promise.resolve());
      // Never closes: after a print that ran out of time, that is no second thing to report.
      const close = vi.fn(() => new Promise<never>(() => undefined));
      const page = { route: vi.fn(), setContent: at('content'), pdf: at('pdf') };
      const browser = { newContext: async () => ({ newPage: async () => page }), close } as unknown as Browser;
      warn.mockClear();
      // A launch that comes back after the bound: the browser it brings is closed all the same.
      launch.mockImplementationOnce(() => new Promise((ok) => setTimeout(ok, stage === 'launch' ? 100 : 0, browser)));
      await expect(printPdf('<p>x</p>', 50)).rejects.toMatchObject({ stage });
      expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ timeout: 50 }));
      expect(close).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.map(([m]) => m)).toEqual([{ event: 'resume-print', stage, error: 'TimeoutError', ms: expect.any(Number) }]);
    }
  } finally {
    vi.restoreAllMocks();
  }
});

it('a browser that does not close holds the print no longer than its bound, and is logged', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const launch = vi.spyOn(chromium, 'launch');
  try {
    const page = { route: vi.fn(), setContent: vi.fn(), pdf: async () => Buffer.from('%PDF-x') };
    const browser = { newContext: async () => ({ newPage: async () => page }), close: () => new Promise<never>(() => undefined) };
    launch.mockResolvedValueOnce(browser as unknown as Browser);
    expect(await printPdf('<p>x</p>', 50)).toEqual(Buffer.from('%PDF-x'));
    expect(warn.mock.lastCall?.[0]).toEqual({ event: 'resume-print', stage: 'close', error: 'TimeoutError' });
  } finally {
    vi.restoreAllMocks();
  }
});
