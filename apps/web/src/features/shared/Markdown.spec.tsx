import { act, fireEvent, render, screen } from '@testing-library/react';
import { useCopy } from '@/lib/use-copy';
import { Markdown } from './Markdown';
import { lex, linkOf, plain } from './markdown-parse';

const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
const show = (text: string, props: { live?: boolean; drafts?: boolean } = {}) => render(<Markdown text={text} {...props} />).container;
const links = (c: HTMLElement) => [...c.querySelectorAll('a')];
/** The words on screen, without our own labels: what a person reads of the message. */
const seen = (c: HTMLElement) => (c.textContent ?? '').replace(/\s+/g, '');

const HOSTILE = [
  '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '<iframe src=https://e.test></iframe>', '<form action=/x><input name=q></form>', '<svg onload=alert(1)></svg>', 'a <b>b</b> <a href="javascript:x">c</a>',
  '![x](https://e.test/?q=secret)', '![x](data:image/png;base64,AAAA)', '[![i](https://e.test/p.png)](https://e.test)', '![a][r]\n\n[r]: https://e.test/p.png',
  '[a](javascript:alert(1))', '[a](java&#115;cript:alert(1))', '[a](java\tscript:alert(1))', '[a](<java\nscript:alert(1)>)', '[a](&#x09;javascript:x)', '<javascript:alert(1)>', '[a](data:text/html,x)', '[a](//e.test/x)', '[a](vbscript:x)', '[a](file:///etc/passwd)', '[mail](mailto:me@x.test)', 'me@x.test', '[x]\n\n[x]: javascript:alert(1)',
  '| <img src=x> | [a](javascript:x) |\n|---|---|\n| ![i](https://e.test/i) | <script>x</script> |', '- [ ] <input>\n- [x] done', '```\n<img src=x>\n```', '```answer\n<img src=x> [a](javascript:x)\n```', '> <img src=x>', '# <img src=x>', '**<img src=x>**',
];

describe('I1: nothing from the text becomes live markup', () => {
  it.each(HOSTILE)('%j', (text) => {
    for (const drafts of [false, true]) {
      const c = show(text, { drafts });
      expect(c.querySelector('img, iframe, script, form, input, object, embed, video, style, link, base, meta, svg:not(.lucide)')).toBeNull();
      for (const el of c.querySelectorAll('*')) for (const a of el.getAttributeNames()) expect(a.startsWith('on')).toBe(false);
      for (const a of links(c)) {
        expect(a.getAttribute('href')).toMatch(/^https?:\/\//);
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
      }
    }
  });
});

/** The marks a form may consume, by name. Each entry below lists the ones it expects to lose; everything else must survive, leading spaces too. */
const MARK: Record<string, (s: string) => string> = {
  rule: (s) => s.replace(/^-{3,}$/gm, ''), // drawn as a line
  bullet: (s) => s.replace(/^ *- /gm, ''), // drawn by the list, nesting too
  number: (s) => s.replace(/^\d+\. /gm, ''),
  heading: (s) => s.replace(/^#+ /gm, ''),
  quote: (s) => s.replace(/^(?:> ?)+/gm, ''),
  backtick: (s) => s.replace(/`/g, ''),
  dunder: (s) => s.replace(/__(name|main)__/g, '$1'), // Markdown bold: a known loss outside a fence
  escape: (s) => s.replace(/\\(?=_)/g, ''), // "\_" is how Markdown writes a plain "_"
};
type Pasted = { text: string; screen?: string[]; copy?: string[] };
const PASTED: Record<string, Pasted> = {
  python: { text: 'def f(x):\n    if x:\n        return 1\n\n    return 0' },
  dunder: { text: 'if __name__ == "__main__":\n    main(*args, **kwargs)', screen: ['dunder'], copy: ['dunder'] },
  script: { text: 'function f(a) {\n  const x = a * 2; // note\n  if (a && b || !c) {\n    return `t ${x}`;\n  }\n}', screen: ['backtick'], copy: ['backtick'] },
  go: { text: 'func main() {\n\tfor i := 0; i < n; i++ {\n\t\tfmt.Println("a\\n", x[i])\n\t}\n}' },
  yaml: { text: '---\nname: ci\non:\n  push:\n    branches: [main]\njobs:\n  steps:\n    - run: |\n        echo hi\n---\n# the end', screen: ['rule', 'heading'], copy: ['heading'] },
  shell: { text: 'docker run \\\n  -p 80:80 \\\n  -e HOME=$HOME \\\n  image:latest && echo "done" | tee ~/run.log' },
  mail: { text: 'On Monday, Sam wrote:\n> Hi,\n>     indented\n> thanks\n\nThanks,\n--\nSam', screen: ['quote'], copy: ['quote'] },
  form: { text: 'Name:____Date:____\nPhone: ______\n\nSignature\n\n______\n\nDate: __/__/____\n[ ] yes  [x] no\n___ I agree ___' },
  address: { text: 'Jane Doe\n  221B Baker St.\n  Apt #4\nLondon NW1 6XE, UK\n+44 (0)20 7946-0958\njane@x.test' },
  ascii: { text: '+------+-----+\n| name | qty |\n+------+-----+\n| a    |   2 |\n+------+-----+' },
  csv: { text: 'id,name,pay,note\n1,"Doe, J",$120,000,5*3\n2,"Roe, R",$90,000,a_b|c' },
  log: { text: '2026-12-27T10:00:00Z ERROR [worker-1] failed: ECONNRESET (attempt 2/3)\n    at Object.<anonymous> (/srv/app_v2/__init__.py:3)\n    at /srv/node_modules/.bin/*\n==========' },
  resume: { text: 'Experience\n- Led a team of 5\n  - cut cost ~30%\n- Built C++ / C# services\n• Shipped v2.0', screen: ['bullet'] },
  prices: { text: '$120k - $140k + 10% bonus\n~$5/hr, €1.200,50\n>50k\n<= 3' },
  dates: { text: '2024. I joined\n12/27/2026 - Present\n2019–2021', screen: ['number'] },
  emoji: { text: '🚀 Launch ✅ done 👨‍👩‍👧 :)\n  ¯\\_(ツ)_/¯', screen: ['escape'], copy: ['escape'] },
  block: { text: 'Question: Why us?\nDraft: I like your work.\n\n  A second, indented paragraph.\nInstruction: <how do you want to change this?>' },
};
const TYPED = [
  '<how do you want to change this?>', 'Instruction: <how do you want to change this?>', '<your name here>', 'Dear <Hiring Manager>,\n\nI am <your name here>.', '<div>\nraw block\n</div>', '<!-- note to self -->', 'a <br> b',
  '[x]: http://y', '[a]: one\n[a]: two', '[1] see below\n\n[1]: http://y.test', '&amp; &copy; &lt;b&gt;', 'A & B &#33; &#38; C', '    indented form text\n    second line', 'Title\n===', 'Salary:\n>50k', 'me@x.test', '[mail](mailto:me@x.test)',
  '[a](https://a.test "Salary 100k")', '![a](https://a.test/p "a title")', '~/.config and ~$120k', 'x_y_z snake_case', '2 < 3 > 1', 'Q: what?\nA: that.', '```<your name here>\nbody\n```', '~~~ my own words\nbody\n~~~', '__init__.py and src/__init__.py:3', 'a ___ b ____ c', 'x_______',
];
const BLOCK = new Set(['P', 'DIV', 'LI', 'PRE', 'BR', 'BLOCKQUOTE', 'UL', 'OL', 'HR', 'SECTION']);
/** The message's lines as a person sees them. */
const drawn = (n: Node): string => (n.nodeType === 3 ? (n as Text).data : `${BLOCK.has(n.nodeName) ? '\n' : ''}${[...n.childNodes].map(drawn).join('')}${BLOCK.has(n.nodeName) ? '\n' : ''}`);
const lines = (s: string) => s.split('\n').map((l) => l.trimEnd()).filter(Boolean);
const without = (text: string, marks: string[] = []) => lines(marks.reduce((s, m) => MARK[m](s), text));
/** Screen and copy hold every line of what was pasted, in order, but for the named marks. */
function keeps(text: string, screen: string[], copy: string[]) {
  const view = render(<Markdown text={text} />);
  expect(lines(drawn(view.container)), `screen of ${JSON.stringify(text)}`).toEqual(screen);
  view.unmount();
  expect(lines(plain(text)), `copy of ${JSON.stringify(text)}`).toEqual(copy);
}

describe('I2: nothing typed is lost', () => {
  it.each(TYPED)('%j', (text) => keeps(text, lines(text), lines(text)));

  it.each(Object.keys(PASTED))('pasted: %s', (name) => {
    const { text, screen, copy } = PASTED[name];
    keeps(text, without(text, screen), without(text, copy));
  });

  it('random mixes of what is pasted', () => {
    let seed = 5;
    const names = Object.keys(PASTED);
    const pick = () => PASTED[names[(seed = (seed * 48271) % 2147483647) % names.length]];
    for (let n = 0; n < 400; n++) {
      const some = Array.from({ length: 2 + (n % 3) }, pick);
      keeps(some.map((p) => p.text).join('\n\n'), some.flatMap((p) => without(p.text, p.screen)), some.flatMap((p) => without(p.text, p.copy)));
    }
  }, 60_000);

  it('rules of * and - are drawn as lines and copied as typed; a line of _ is text', () => {
    expect(show('a\n\n***\n\nb\n\n---\n\n* * *').querySelectorAll('hr')).toHaveLength(3);
    expect(plain('a\n\n***\n\nb\n\n---\n\n* * *')).toBe('a\n\n***\n\nb\n\n---\n\n* * *');
    expect(show('a\n\n______\n\n_ _ _').querySelector('hr')).toBeNull();
    expect(plain('a\n\n______\n\n_ _ _')).toBe('a\n\n______\n\n_ _ _');
  });

  it.each(['___word___', '____a b____', 'a ____b__', '__a b____', 'Sign: ______ Date: ______', '_a_______ b', '__a _b___ c', '___a_ b', '___a b__ c', '___/_)__', '___(__[_'])('no emphasis for three or more _: %j', (text) => keeps(text, [text], [text]));

  it.each(['__bold__.', 'It is __bold__. Next', 'a __b__.\nc'])('two _ around words is still bold: %j', (text) => {
    expect(show(text).querySelector('strong')).toBeTruthy();
  });

  it('a list item keeps the indentation of its further lines, and quoted lines too', () => {
    keeps('- a\n      deeper', ['a', '    deeper'], ['- a', '    deeper']);
    keeps('> x:\n>     y', ['x:', '    y'], ['x:', '    y']);
  });

  it('a paragraph cut by a table that turns out not to be one stays whole', () => {
    keeps('  a\n|x|y|\n|-|\n  b', ['  a', '|x|y|', '|-|', '  b'], ['  a', '|x|y|', '|-|', '  b']);
  });

  it.each(['Best regards,\nLong\n---', 'Salary:\n>50k', 'Sign:\n____\nDate', 'name: x\n  a: 1\n|x|y|\n|-|\nb'])('lines typed together stay one paragraph: %j', (text) => {
    expect(render(<Markdown text={text} />).container.querySelectorAll('p')).toHaveLength(1);
    expect(plain(text).replace('\n\n---', '\n---')).toBe(text);
  });

  it('a line before an arriving list does not split', () => {
    const v = render(<Markdown live text={'Plan.\nTwo things:'} />);
    const p = v.container.querySelector('p');
    for (const more of ['\n', '\n-', '\n- ', '\n- a']) {
      v.rerender(<Markdown live text={`Plan.\nTwo things:${more}`} />);
      expect(v.container.querySelectorAll(':scope > div > p'), more).toHaveLength(1);
      expect(v.container.querySelector('p')).toBe(p);
    }
  });

  it('a paragraph keeps its spaces and line breaks', () => {
    expect(show('a   b').querySelector('p')!.className.split(' ')).toContain('whitespace-pre-wrap');
  });

  it('shows typed HTML and a definition line as typed', () => {
    expect(show('<how do you want to change this?>').textContent).toBe('<how do you want to change this?>');
    expect(show('<your name here>').textContent).toBe('<your name here>');
    expect(show('A & B &#33;').textContent).toBe('A & B &#33;');
    expect(plain('A & B &#33;')).toBe('A & B &#33;');
    expect(plain('<your name here>')).toBe('<your name here>');
  });

  it('2,000 nested quotes are shown as typed, and nesting past the cap too', () => {
    const deep = `${'>'.repeat(2000)} end`;
    expect(seen(show(deep))).toBe(seen({ textContent: deep } as HTMLElement));
    expect(plain(deep)).toBe(deep);
    const c = show(`${'> '.repeat(25)}end`);
    expect(c.querySelectorAll('blockquote').length).toBe(21);
    expect(c.textContent).toContain('> > > end');
    expect(plain(`${'> '.repeat(25)}end`)).toContain('> > > end');
  });

  it('text past 20,000 characters is shown plain', () => {
    const long = `**a** ${'x'.repeat(19_994)}`;
    expect(show(long).querySelector('strong')).toBeTruthy();
    expect(show(`${long}x`).querySelector('strong')).toBeNull();
  });
});

const card = (c: HTMLElement) => [...c.querySelectorAll('[data-draft]')].map((d) => d.textContent);
const DRAFTS: [string, string][] = [
  ['5*3*2 = 30', '5*3*2 = 30'], ['C*, D*, E*', 'C*, D*, E*'], ['src/**/test/**', 'src/**/test/**'], ['f(*args, **kw)', 'f(*args, **kw)'], ['items[0](1)', 'items[0](1)'],
  ['one\r\ntwo', 'one\ntwo'], ['\n  \n  kept indent\n\nlast\n\n  ', '  kept indent\n\nlast'], ['I am **very** keen on **the team**.', 'I am very keen on the team.'], ['**/*.ts and 2**10**2', '**/*.ts and 2**10**2'], ['x **kw**y', 'x **kw**y'], ['<your name here>\n- a\n# b', '<your name here>\n- a\n# b'],
];

describe('I3: a draft copies what its card shows', () => {
  it.each(DRAFTS)('%j', async (body, want) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    const c = show(`Here:\n\n\`\`\`answer\n${body}\n\`\`\`\n\nDone.`, { drafts: true });
    expect(card(c)).toEqual([want]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy draft' })); });
    expect(writeText).toHaveBeenCalledWith(want);
    expect(plain(`\`\`\`answer\n${body}\n\`\`\``, { drafts: true })).toBe(want);
  });

  it('two drafts, a card each, each with its own copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    const c = show('```answer\nfirst\n```\nor\n```Answer two\nsecond\n```', { drafts: true });
    expect(card(c)).toEqual(['first', 'second']);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Copy draft' })[1]); });
    expect(writeText.mock.calls).toEqual([['second']]);
  });

  it('an unclosed draft is a card and copies, once it has stopped', () => {
    const c = show('```answer\nI would', { drafts: true });
    expect(card(c)).toEqual(['I would']);
    expect(screen.getByRole('button', { name: 'Copy draft' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('live: a press on an unfinished draft\'s copy does nothing, and focus on it stays as it becomes ready', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    const v = render(<Markdown live drafts text={'```answer\nDear'} />);
    const b = screen.getByRole('button', { name: 'Copy draft' }) as HTMLButtonElement;
    b.focus();
    await act(async () => { b.click(); });
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(b.disabled).toBe(false);
    v.rerender(<Markdown live drafts text={'```answer\nDear team\n```\n'} />);
    expect(document.activeElement).toBe(b);
    await act(async () => { b.click(); });
    expect(writeText.mock.calls).toEqual([['Dear team']]);
  });

  it('live: copy is disabled only while that draft\'s fence is open', () => {
    const open = (text: string) => {
      const view = render(<Markdown text={text} live drafts />);
      const out = screen.getAllByRole('button', { name: 'Copy draft' }).map((b) => b.getAttribute('aria-disabled') === 'true');
      view.unmount();
      return out;
    };
    expect(open('```answer\nI would')).toEqual([true]);
    expect(open('```answer\nI would\n``')).toEqual([true]);
    expect(open('````answer\nI would\n```')).toEqual([true]);
    expect(open('~~~answer\nI would\n```')).toEqual([true]);
    expect(open('```answer\nI would\n```')).toEqual([false]);
    expect(open('```answer\none\n```\n\n```answer\ntw')).toEqual([false, true]);
  });

  it('a card only where drafts are drawn, and never inside a quote', () => {
    const block = '```answer\n**so** keen\n```';
    expect(card(show(block))).toEqual([]);
    expect(show(block).querySelector('pre')!.textContent).toBe('**so** keen');
    expect(plain(block)).toBe('**so** keen');
    const quoted = '> ```answer\n> **so** keen\n> ```';
    expect(card(show(quoted, { drafts: true }))).toEqual([]);
    expect(show(quoted, { drafts: true }).querySelector('blockquote pre')!.textContent).toBe('**so** keen');
    expect(plain(quoted, { drafts: true })).toBe('**so** keen');
    expect(card(show('- item\n\n  ```answer\n  in a list\n  ```', { drafts: true }))).toEqual(['in a list']);
  });

  it('the header stays at the top of the messages pane while the card scrolls', () => {
    const head = show('```answer\nx\n```', { drafts: true }).querySelector('[data-draft]')!.previousElementSibling!;
    for (const k of ['sticky', '-top-4', '[@media(height<480px)]:-top-[4px]', 'bg-accent']) expect(head.className.split(' ')).toContain(k);
    expect(head.textContent).toContain('Draft answer');
    expect(head.parentElement!.className.split(' ')).not.toContain('overflow-hidden');
  });
});

/** The address shown beside the one link of `text`: null when none. */
const beside = (text: string) => {
  const c = show(text);
  const el = c.querySelector('[data-address]');
  return el ? { warn: el.getAttribute('data-warn'), text: el.textContent } : null;
};

describe('I4: the site shown is the site opened', () => {
  it.each<[string, string, string]>([
    ['a label naming another site', '[linkedin.com](https://evil.test/x)', 'goes to evil.test/x'],
    ['a URL label naming another site', '[see https://linkedin.com/a](https://evil.test)', 'goes to evil.test'],
    ['a www label naming another site', '[at www.linkedin.com now](https://evil.test)', 'goes to evil.test'],
    ['userinfo', '[linkedin.com](https://linkedin.com@evil.test/)', 'goes to evil.test'],
    ['userinfo, bare', 'https://linkedin.com@evil.test/', 'goes to evil.test'],
    ['a Cyrillic host under a Latin label', '[apple.com](https://аpple.com/)', 'goes to xn--pple-43d.com'],
    ['a zero-width space in the label', '[lin​kedin.com](https://evil.test)', 'goes to evil.test'],
    ['full-width letters', '[ｌinkedin.com](https://evil.test)', 'goes to evil.test'],
    ['a variation selector after the name', '[linkedin.com️](https://evil.test)', 'goes to evil.test'],
    ['a name that only ends like the site', '[xa.test](https://a.test)', 'goes to a.test'],
    ['a full-width full stop', '[linkedin．com](https://evil.test)', 'goes to evil.test'],
    ['a code label', '[`linkedin.com`](https://evil.test)', 'goes to evil.test'],
    ['a child of another', '[linkedin.com](https://linkedin.com.evil.test)', 'goes to linkedin.com.evil.test'],
  ])('%s warns', (_, text, want) => {
    expect(beside(text)).toEqual({ warn: 'goes', text: want });
    expect(show(text).querySelector('[data-address] svg.lucide-triangle-alert')).toBeTruthy();
  });

  it.each<[string, string, string]>([
    ['another path on the same site', '[https://a.test/other](https://a.test/x)', 'a.test/x'],
    ['plain words', '[Apply here](https://a.test/x)', 'a.test/x'],
    ['a name in a sentence, no scheme', '[Apply at linkedin.com now](https://a.test)', 'a.test'],
    ['Node.js is a file name, not a site', '[Node.js](https://a.test)', 'a.test'],
    ['report.pdf too', '[report.pdf](https://a.test/r)', 'a.test/r'],
    ['a name on its own line of a label is not the whole label', '[see\nlinkedin.com](https://a.test)', 'a.test'],
    ['a child of the site it names', '[jobs.a.test](https://a.test)', 'a.test'],
    ['a parent site', '[a.test](https://jobs.a.test/x)', 'jobs.a.test/x'],
    ['a Cyrillic host shows as punycode', '<https://аpple.com/>', 'xn--pple-43d.com'],
    ['a label with a direction mark is not the address', '[\u200Fmoc.elppa](https://moc.elppa)', 'moc.elppa'],
    ['a port is kept', '[here](https://a.test:8443/x)', 'a.test:8443/x'],
  ])('%s: the address, no warning', (_, text, want) => {
    expect(beside(text)).toEqual({ warn: null, text: want });
  });

  it.each([
    'https://a.test/x', '<https://a.test/x>', 'www.a.test', '[a.test](https://a.test/jobs/1)', '[A.test](https://a.test)', '[www.a.test](https://a.test)', '[https://a.test](https://a.test/)', '[https://a.test/x](https://a.test/x)', '[a.test/jobs](https://a.test/jobs)', 'https://A.test/X', '[](https://a.test/x)', '[ ](https://a.test)', '[​](https://a.test)', '[ㅤ](https://a.test)',
  ])('%j: the text is the site, no second address', (text) => {
    expect(beside(text)).toBeNull();
    expect(links(show(text))[0].textContent!.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '')).not.toBe('');
  });

  it('an empty label shows the address', () => {
    expect(links(show('[](https://a.test/x)'))[0].textContent).toBe('https://a.test/x');
  });

  it('data: 40 characters of query and hash are quiet, 41 warn', () => {
    const at = (n: number) => `[go](https://a.test/p?q=${'a'.repeat(n - 3)})`;
    expect(beside(at(40))!.warn).toBeNull();
    expect(beside(at(41))).toMatchObject({ warn: 'data' });
    expect(beside(at(41))!.text).toMatch(/^sends data to a\.test/);
    expect(beside(`[go](https://a.test/p?${'a'.repeat(19)}#${'b'.repeat(20)})`)!.warn).toBe('data');
    expect(beside(`see https://a.test/?token=${'a'.repeat(47)}`)!.warn).toBe('data');
    expect(beside(`[go](https://a.test/${'p'.repeat(80)})`)!.warn).toBeNull();
  });

  it('a long address is cut after 12 characters of path, and opens', () => {
    const c = show(`[go](https://a.test/${'p'.repeat(50)})`);
    const button = screen.getByRole('button', { name: 'Show 39 more characters' });
    expect(c.querySelector('[data-address] bdi')!.textContent).toBe(`a.test/${'p'.repeat(11)}`);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(c.querySelector('[data-address] bdi')!.textContent).toBe(`a.test/${'p'.repeat(50)}`);
    expect(button.textContent).toBe('Show less');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(button.textContent).toBe('Show 39 more characters');
  });

  it('an address of 44 characters is whole, 45 is cut', () => {
    const at = (n: number) => show(`[go](https://a.test/${'p'.repeat(n - 7)})`).querySelector('button');
    expect(at(44)).toBeNull();
    expect(at(45)).toBeTruthy();
    expect(show(`[go](https://${'h'.repeat(50)}.test/x)`).querySelector('button')).toBeNull();
  });

  it('a label with an impossible address in it still draws, and warns', () => {
    expect(beside('[http://%zz](https://a.test)')!.warn).toBe('goes');
  });

  it('labels and addresses are isolated, the address left to right, the full one as the title', () => {
    const c = show('[x‮y](https://a.test/q) ![z](https://a.test/i.png)');
    expect(links(c)[0].firstElementChild!.tagName).toBe('BDI');
    expect(links(c)[0].title).toBe('https://a.test/q');
    expect([...c.querySelectorAll('bdi bdi[dir="ltr"]')].map((b) => b.textContent)).toEqual(['a.test/q', 'https://a.test/i.png']);
  });

  it('&amp; in an address is decoded, except in an autolink', () => {
    expect(links(show('[a](https://a.test/?q=1&amp;b=2)'))[0].getAttribute('href')).toBe('https://a.test/?q=1&b=2');
    expect(links(show('<https://a.test/?q=1&amp;b=2>'))[0].getAttribute('href')).toBe('https://a.test/?q=1&amp;b=2');
  });

  it('a link inside a link is one link; an image in a link gives its alt', () => {
    const c = show('[<https://b.test>](https://c.test) [![logo](https://i.test/p.png)](https://d.test)');
    expect(c.querySelector('a a')).toBeNull();
    expect(links(c)[1].textContent).toBe('logo');
  });

  it('an image is named, never loaded', () => {
    expect(show('![A chart](https://a.test/c.png)').textContent).toBe('Image not loaded: A chart · https://a.test/c.png');
    expect(show('![](https://a.test/c.png)').textContent).toBe('Image not loaded: no name · https://a.test/c.png');
  });
});

const SAMPLE = [
  '## Pay', '', 'It is **good**, see [the post](https://jobs.a.test/p/123?ref=x) and https://b.test/very/long/path.', 'Also <https://c.test/z> and www.d.test.', '',
  '| Role | Pay |', '|---|---|', '| dev | https://e.test/pay |', '', '1. one', '2. two *now*', '', '```answer', 'I would **love** to.', '```', '', '[r]: https://f.test/ref', 'End https://g.test/end',
].join('\n');
const FULL = ['https://jobs.a.test/p/123?ref=x', 'https://b.test/very/long/path', 'https://c.test/z', 'http://www.d.test/', 'https://e.test/pay', 'https://f.test/ref', 'https://g.test/end'];

describe('arriving (I6, A3)', () => {
  it('every prefix draws, with no link to an unfinished address', () => {
    const view = render(<Markdown text="" live drafts />);
    for (let n = 1; n <= SAMPLE.length; n++) {
      view.rerender(<Markdown text={SAMPLE.slice(0, n)} live drafts />);
      for (const a of links(view.container)) expect(FULL, `at ${JSON.stringify(SAMPLE.slice(n - 30, n))}`).toContain(a.getAttribute('href'));
    }
    // The last address is still the end of the text: it is a link once the answer is whole.
    expect(links(view.container).map((a) => a.getAttribute('href'))).toEqual(FULL.slice(0, -1));
    view.rerender(<Markdown text={SAMPLE} drafts />);
    expect(links(view.container).map((a) => a.getAttribute('href'))).toEqual(FULL);
  });

  it('a closed <address> at the end is a link while arriving', () => {
    expect(links(show('see <https://a.test>', { live: true }))).toHaveLength(1);
  });

  it('keeps the node when text is cut back, and follows text that changes', () => {
    const view = render(<Markdown text="Because of" live />);
    const node = view.container.querySelector('p span')!.firstChild as Text;
    view.rerender(<Markdown text="Because" live />);
    expect(view.container.querySelector('p span')!.firstChild).toBe(node);
    expect(node.data).toBe('Because');
    view.rerender(<Markdown text="Other words" />);
    expect(view.container.textContent).toBe('Other words');
  });

  it('keeps the same text node as text grows, in a paragraph and a draft', () => {
    const node = (c: HTMLElement, sel: string) => c.querySelector(sel)!.firstChild;
    const view = render(<Markdown text="Because of" live />);
    const first = node(view.container, 'p span');
    view.rerender(<Markdown text="Because of the pay" live />);
    expect(node(view.container, 'p span')).toBe(first);
    view.rerender(<Markdown text="Because of the pay.\n\nAnd **more**" />);
    expect(node(view.container, 'p span')).toBe(first);
    const d = render(<Markdown text={'```answer\nI am'} live drafts />);
    const body = node(d.container, '[data-draft] span');
    d.rerender(<Markdown text={'```answer\nI am keen\n```'} drafts />);
    expect(node(d.container, '[data-draft] span')).toBe(body);
    expect(d.container.querySelector('[data-draft]')!.textContent).toBe('I am keen');
  });
});

describe('the Markdown drawn', () => {
  it('draws the listed forms', () => {
    const c = show('# Head\n\npara\nnext *it* **bo** ~~out~~ `co`\n\n> quote\n\n---\n\n- a\n  - b\n\n```js\nx  =  1\n```\n\n| h |\n|---|\n| c |');
    for (const sel of ['p br', 'em', 'strong', 'del', 'code', 'blockquote', 'hr', 'ul ul li', 'pre', 'table th', 'table td']) expect(c.querySelector(sel), sel).toBeTruthy();
    expect(c.querySelector('h1, h2, h3')).toBeNull();
    expect(screen.getByRole('region', { name: 'Table' }).tabIndex).toBe(0);
    expect(screen.getByRole('region', { name: 'Code' }).textContent).toBe('x  =  1');
  });

  it.each(['5*3*2 and 4*3', 'src/**/x and src/**/test/**', 'a*/b*', 'C*, D*, E*', 'f(*args, **kw)', '/*comment*/ x', '*/path/*', '~$120k-~$140k', '~a~', 'a*word* more', '*word*s', 'and/*or*', '*or*/and', 'a**bold** c', '**/etc** here', 'see **src/** now', 'x **kw**y'])('%j stays as typed', (text) => {
    const c = show(text);
    expect(c.querySelector('em, strong, del')).toBeNull();
    expect(c.textContent).toBe(text);
  });

  it('accepted stars mark what is inside them', () => {
    expect(show('**a *b* `c`**').querySelector('strong em')?.textContent).toBe('b');
    expect(show('**a *b* `c`**').querySelector('strong code')?.textContent).toBe('c');
  });

  it('indented text and === are not code or headings, ">50k" is not a quote', () => {
    expect(show('    indented\n    more').querySelector('pre')).toBeNull();
    const title = show('Title\n===');
    expect(title.querySelector('.font-semibold')).toBeNull();
    expect(title.textContent).toBe('Title===');
    for (const text of ['>50k', 'Salary:\n>50k', '- >5 years']) expect(show(text).querySelector('blockquote'), text).toBeNull();
    expect(show('>\n> q').querySelector('blockquote')).toBeTruthy();
  });

  it('nesting inside a line stops at the cap, on screen and copied', () => {
    const deep = `${'*a _b '.repeat(20)}end${' b_ a*'.repeat(20)}`;
    expect(show(deep).querySelectorAll('em').length).toBe(21);
    expect(show(deep).textContent).toContain('b_ a');
    expect(plain(deep)).toContain('b_ a');
  });

  it.each<[string, string[]]>([
    ['これは**重要**です', ['重要']], ['中**文**字', ['文']], ['**A**/**B**', ['A', 'B']], ['(**x**) and **y**.', ['x', 'y']],
  ])('%j is bold', (text, want) => {
    expect([...show(text).querySelectorAll('strong')].map((s) => s.textContent)).toEqual(want);
  });

  it('a list starts where it says and keeps its own numbers, on screen and copied', () => {
    expect([...show('3. c\n4. d').querySelectorAll('li')].map((l) => l.value)).toEqual([3, 4]);
    expect([...show('1. a\n3. c').querySelectorAll('li')].map((l) => l.value)).toEqual([1, 3]);
    expect(plain('1. a\n3. c')).toBe('1. a\n3. c');
    expect(plain('1) a\n2) b')).toBe('1) a\n2) b');
  });

  it('table cells past the header join the last one', () => {
    const c = show('| a | b |\n|---|---|\n| 1 | 2 | **3** | 4\\|5 |');
    expect([...c.querySelectorAll('td')].map((d) => d.textContent)).toEqual(['1', '2 | 3 | 4|5']);
    expect(c.querySelector('td strong')).toBeTruthy();
    expect(plain('| a | b |\n|---|---|\n| 1 | 2 | 3 |')).toBe('a\tb\n1\t2 | 3');
  });

  it('copies words without marks', () => {
    expect(plain('# H\n\n**b** and `c` [t](https://a.test/x) https://b.test ![alt](https://c.test/i)\nnext\n\n- one\n  - two\n- [x] done\n\n> q\n\n---\n\n```\nk\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'))
      .toBe('H\n\nb and c t (https://a.test/x) https://b.test alt (https://c.test/i)\nnext\n\n- one\n  - two\n- [x] done\n\nq\n\n---\n\nk\n\na\tb\n1\t2');
    expect(plain('[a.test](https://a.test/jobs/1)')).toBe('a.test (https://a.test/jobs/1)');
    expect(plain('[](https://a.test/x) www.a.test')).toBe('https://a.test/x www.a.test');
    expect(plain('[m](mailto:a@b.test)')).toBe('[m](mailto:a@b.test)');
    expect(plain('[a](https://a.test "Salary 100k")')).toBe('[a](https://a.test "Salary 100k")');
    expect(plain('[![logo](https://i.test/p.png)](https://d.test/x)')).toBe('logo (https://d.test/x)');
    expect(plain('![a](https://a.test/p "t") [<https://b.test>](https://c.test/x)')).toBe('![a](https://a.test/p "t") <https://b.test> (https://c.test/x)');
    expect(plain('- [x] done\n\n- [ ] not')).toBe('- [x] done\n- [ ] not');
  });

  it.each([`${'>'.repeat(2000)}x`, '*a*b '.repeat(4000), '**a '.repeat(5000), 'a_'.repeat(10000), '['.repeat(20000), '\n'.repeat(19999) + 'x', 'h'.repeat(20000), `<pre>${'\n'.repeat(19000)}x`, `${'**a '.repeat(22)}${'b**c '.repeat(22)}`, `a${'_'.repeat(19_998)}a`])('a hostile run is drawn in under 2 s', (text) => {
    const from = performance.now();
    show(text, { live: true, drafts: true });
    expect(performance.now() - from).toBeLessThan(2000);
  });
});

describe('useCopy (I9)', () => {
  afterEach(() => vi.useRealTimers());
  function Probe() {
    const { state, copy } = useCopy();
    return <button type="button" onClick={() => void copy('t')}>{state}</button>;
  }
  const press = () => act(async () => { fireEvent.click(screen.getByRole('button')); });
  const state = () => screen.getByRole('button').textContent;
  const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

  it.each<[string, unknown]>([['refusing', { writeText: () => Promise.reject(new Error('no')) }], ['missing', undefined]])('a %s clipboard gives failed, then idle', async (_, value) => {
    vi.useFakeTimers();
    clipboard(value);
    render(<Probe />);
    await press();
    expect(state()).toBe('failed');
    await wait(1500);
    expect(state()).toBe('idle');
  });

  it('copied for 1.5 s, and a second press restarts the time', async () => {
    vi.useFakeTimers();
    clipboard({ writeText: () => Promise.resolve() });
    render(<Probe />);
    await press();
    await wait(1000);
    await press();
    await wait(1000);
    expect(state()).toBe('copied');
    await wait(500);
    expect(state()).toBe('idle');
  });

  it('takes its own time, and reset drops "copied" at once', async () => {
    vi.useFakeTimers();
    clipboard({ writeText: () => Promise.resolve() });
    function Timed() {
      const { state, copy, reset } = useCopy(2000);
      return <><button type="button" onClick={() => void copy('t')}>{state}</button><button type="button" onClick={reset}>reset</button></>;
    }
    render(<Timed />);
    const [button, clear] = screen.getAllByRole('button') as [HTMLElement, HTMLElement];
    await act(async () => { fireEvent.click(button); });
    await wait(1999);
    expect(button.textContent).toBe('copied');
    await wait(1);
    expect(button.textContent).toBe('idle');
    await act(async () => { fireEvent.click(button); });
    fireEvent.click(clear);
    expect(button.textContent).toBe('idle');
  });

  it('is not "copied" before the clipboard accepts', async () => {
    let accept = () => undefined as void;
    clipboard({ writeText: () => new Promise<void>((r) => { accept = r; }) });
    render(<Probe />);
    await press();
    expect(state()).toBe('idle');
    await act(async () => accept());
    expect(state()).toBe('copied');
  });

  it('the card says "Copied", or shows "Couldn\'t copy"', async () => {
    clipboard({ writeText: () => Promise.resolve() });
    show('```answer\nx\n```', { drafts: true });
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy draft' })); });
    expect(status.textContent).toBe('Copied');
    expect(status.className).toContain('sr-only');
    expect(screen.getByRole('button', { name: 'Copy draft' }).querySelector('svg.lucide-check')).toBeTruthy();
    clipboard(undefined);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy draft' })); });
    expect(status.textContent).toBe("Couldn't copy");
    expect(status.className).not.toContain('sr-only');
  });
});

describe('addresses, tables and arriving text: hostile cases', () => {
  it.each<[string, string]>([
    ['<https://аpple.com//xn--pple-43d.com>', 'xn--pple-43d.com//xn--pple-43d.com'],
    ['[https://аpple.com//xn--pple-43d.com](https://аpple.com//xn--pple-43d.com)', 'xn--pple-43d.com//xn--pple-43d.com'],
    ['<https://%65vil.test//evil.test>', 'evil.test//evil.test'],
    ['<https://a.test/\u200Bgpj.exe>', 'a.test/%E2%80%8Bgpj.exe'],
    ['[a.test](https://a.test:8443/)', 'a.test:8443'],
  ])('%j shows the site it opens', (text, want) => {
    expect(beside(text)).toEqual({ warn: null, text: want });
  });

  it('a password alone warns', () => {
    expect(beside('[x](https://:pw@a.test/)')!.warn).toBe('goes');
  });

  it('an IPv6 address in a label is compared as a site', () => {
    expect(beside('[http://[::1]/x](http://[::1]/y)')!.warn).toBeNull();
    expect(beside('<http://[2001:db8::1]:8080/x>')).toBeNull();
    expect(beside('[http://[::1]/](https://a.test)')!.warn).toBe('goes');
  });

  it('an ideographic full stop between Latin letters is a dot, in a sentence it is not', () => {
    expect(beside('[linkedin。com](https://evil.test)')!.warn).toBe('goes');
    expect(beside('[linkedin｡com](https://evil.test)')!.warn).toBe('goes');
    expect(beside('[詳しくは。こちら](https://a.test)')!.warn).toBeNull();
  });

  it('an image is named apart from its address, which cannot reorder itself', () => {
    const text = '![A chart](https://a.test/\u200Fgnp.c)';
    expect([...show(text).querySelectorAll('bdi bdi')].map((b) => b.textContent)).toEqual(['A chart', 'https://a.test/%E2%80%8Fgnp.c']);
    expect(plain(text)).toBe('A chart (https://a.test/%E2%80%8Fgnp.c)');
  });

  it.each<[string, string[]]>([
    ['| a | b |\n|---|---|\n| 1 | 2 \\\\| 3 |', ['1', '2 \\ | 3']],
    ['| a | b |\n|---|---|\n\u00A0| 1 | 2 |', ['', '1 | 2']],
    ['| a | b |\n|---|---|\n| 1 | 2\u00A0| 3 |', ['1', '2\u00A0 | 3']],
    ['| a | b |\n|---|---|\n| 1 | 2 | `x\\|y` |', ['1', '2 | x|y']],
  ])('%j keeps every cell', (text, want) => {
    expect([...show(text).querySelectorAll('td')].map((d) => d.textContent!.replace(/^\u00A0$/, ''))).toEqual(want);
  });

  it('table rows lose no letter, whatever their pipes, backslashes and spaces', () => {
    let seed = 1;
    const pick = () => ['a', 'b', 'c', '|', '|', '\\', ' ', '\t', '\u00A0'][(seed = (seed * 48271) % 2147483647) % 9];
    const letters = (s: string) => s.replace(/[^abc]/g, '');
    for (let n = 0; n < 1500; n++) {
      const rows = [0, 1].map(() => Array.from({ length: 1 + (n % 14) }, pick).join(''));
      const text = `|h|i|\n|-|-|\n${rows.join('\n')}`;
      expect(letters(plain(text).replace(/^h\ti/, '')), JSON.stringify(text)).toBe(letters(rows.join('')));
    }
  });

  const live = (text: string) => links(show(text, { live: true })).length;

  it.each<[string, number]>([
    ['https://a.test/x is it.\n\nmore https://a.test/x', 1],
    ['see https://a.test/x then https://a.test/x', 1],
    ['- https://a.test/x\n- https://a.test/x', 1],
    ['|u|\n|-|\n|https://a.test/x|\n|https://a.test/x', 1],
    ['> https://a.test/x\n\n> https://a.test/x', 1],
    ['> see https://a.te', 0],
    ['- see https://a.te', 0],
    ['**https://a.te**', 0],
    ['see https://jobs.a.test/p?', 0],
    ['|a|b|c|\n|-|-|-|\n|x|https://g.te', 0],
    ['|https://g.te', 0],
    ['|https://a.test/x|\n|-|\n|https://a.test/x', 1],
  ])('while arriving %j has %i links', (text, n) => {
    expect(live(text)).toBe(n);
  });

  it('a draft whose closing fence has trailing spaces is closed', () => {
    show('```answer\nx\n```  ', { live: true, drafts: true });
    expect(screen.getByRole('button', { name: 'Copy draft' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('the copy button is titled', () => {
    show('```answer\nx\n```', { drafts: true });
    expect(screen.getByRole('button', { name: 'Copy draft' }).title).toBe('Copy draft');
  });
});

describe('the last table row and odd hosts', () => {
  it.each<[string, number]>([
    ['|a|b|\n|-|-|\n| https://a.test/x | https://a.test/x', 1],
    ['|a|b|c|\n|-|-|-|\n| https://a.test/x | https://a.test/x', 1],
    ['|a|b|\n|-|-|\n| https://a.test/x | https://a.te', 1],
  ])('while arriving, a finished cell of the last row stays a link: %j', (text, n) => {
    expect(links(show(text, { live: true }))).toHaveLength(n);
  });

  it('a label full of opening brackets costs no square', () => {
    const from = performance.now();
    linkOf('https://a.test/', 'https://['.repeat(40_000));
    expect(performance.now() - from).toBeLessThan(1000);
  });

  it('an ideographic full stop is a dot between any letters that are not CJK', () => {
    expect(beside('[аррӏе。com](https://evil.test)')!.warn).toBe('goes');
    expect(beside('[詳しくはweb。こちら](https://a.test)')!.warn).toBeNull();
    expect(beside('[こちら。com](https://a.test)')!.warn).toBeNull();
  });

  it.each(['[a.test](https://a.test./)', '[https://a.test./x](https://a.test/x)', '[a.test](https://www.a.test./)'])('%j: a trailing dot on a host is the same site', (text) => {
    expect(beside(text)?.warn ?? null).toBeNull();
  });
});

describe('marker runs, direction and label edges', () => {
  it('a link and its address are one left-to-right unit', () => {
    const c = show('א [ok](https://linkedin.com/a) [Apply](https://evil.test) א');
    for (const a of links(c)) {
      expect(a.parentElement!.tagName).toBe('BDI');
      expect(a.parentElement!.getAttribute('dir')).toBe('ltr');
      expect(a.parentElement!.querySelector('[data-address]')).toBeTruthy();
    }
  });

  it('an image and its address are one left-to-right unit', () => {
    const chip = show('![x](https://a.test/c.png)').querySelector('.lucide-image-off')!.parentElement!;
    expect([chip.tagName, chip.getAttribute('dir')]).toEqual(['BDI', 'ltr']);
  });

  it.each(['<https://evil.test\\@linkedin.com>', 'https://evil.test\\@linkedin.com'])('%j shows the site it opens', (text) => {
    expect(beside(text)?.text).toMatch(/^evil\.test\//);
  });

  it.each(['<https://a.test?q>', '<https://a.test#h>', '<https://a.test/x>', '<https://a.test>'])('%j is its own address', (text) => {
    expect(beside(text)).toBeNull();
  });

  it.each(['linkedin.com.', '(linkedin.com)', '<linkedin.com>', '“linkedin.com”!', '[linkedin.com]:'])('the label %j names a site', (label) => {
    expect(linkOf('https://evil.test', label)!.warn).toBe('goes');
    expect(linkOf('https://linkedin.com', label)!.warn).toBeNull();
  });

  it('a label full of punctuation costs no square', () => {
    const from = performance.now();
    linkOf('https://a.test/', `a${'.'.repeat(100_000)}a`);
    expect(performance.now() - from).toBeLessThan(1000);
  });

  it('a selection before the cut survives text cut back', () => {
    const view = render(<Markdown text="Because of" live />);
    const range = document.createRange();
    const node = view.container.querySelector('p span')!.firstChild!;
    range.setStart(node, 0);
    range.setEnd(node, 2);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    view.rerender(<Markdown text="Because" live />);
    expect(getSelection()!.toString()).toBe('Be');
  });
});

describe('a list that turns loose while arriving', () => {
  const LINK = `[go](https://a.test/${'p'.repeat(60)})`;
  const textNodes = (root: Node) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const out: Node[] = [];
    while (walk.nextNode()) out.push(walk.currentNode);
    return out;
  };

  it.each<[string, string, string]>([
    ['plain', `- alpha ${LINK}\n- beta`, '\n\n- gamma'],
    ['ordered', `1. alpha ${LINK}\n2. beta`, '\n\n3. gamma'],
    ['task', `- [x] alpha ${LINK}\n- [ ] beta`, '\n\n- [ ] gamma'],
    ['nested', `- alpha ${LINK}\n  - inner\n- beta`, '\n\n- gamma'],
    ['nested, loose within', `- alpha ${LINK}\n  - inner`, '\n\n  - more\n- gamma'],
    ['blank before a nested list', `- alpha ${LINK}\n  - inner\n- beta`, '\n\n  text under beta\n\n- gamma'],
    ['blank between an item and its list', `- alpha ${LINK}`, '\n\n  - inner\n\n- gamma'],
  ])('keeps its nodes, focus and opened address: %s', (_, start, more) => {
    const view = render(<Markdown text={start} live />);
    fireEvent.click(screen.getByRole('button', { name: /^Show \d+ more/ }));
    const link = links(view.container)[0];
    link.focus();
    const nodes = textNodes(view.container);
    for (let n = 1; n <= more.length; n++) {
      view.rerender(<Markdown text={start + more.slice(0, n)} live />);
      for (const node of nodes) expect(view.container.contains(node), `${node.textContent} at ${JSON.stringify(more.slice(0, n))}`).toBe(true);
      expect(document.activeElement).toBe(link);
      expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
    }
  });

  it.each(['- [x] done\n- [ ] not', '- [x] done\n\n- [ ] not'])('draws a checkbox on its text\'s own line: %j', (text) => {
    expect([...show(text).querySelectorAll('li')].map((li) => [li.children.length, li.firstElementChild!.textContent])).toEqual([[1, '[x] done'], [1, '[ ] not']]);
  });

  it.each<[string, string]>([['1. a\n2. b', ''], ['99. a', ''], ['100. a', '5ch'], ['2024. I joined', '6ch'], ['99. a\n100. b', '5ch'], ['- a', '']])('%j pads for its longest number: %j', (text, pad) => {
    const list = show(text).querySelector<HTMLElement>('ol, ul')!;
    expect(list.style.paddingLeft).toBe(pad);
    expect(list.className).toContain('pl-5');
  });

  it('an ideographic full stop before an ending in another script is a dot', () => {
    expect(beside('[a。рф](https://evil.test)')!.warn).toBe('goes');
  });
});

describe('direction controls, snake_case and symbols beside a label', () => {
  const CONTROLS = /[\u202A-\u202E\u2066-\u2069]/;
  const ALL = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';

  it.each([
    `a${ALL}b`, `[${ALL}ok](https://a.test/x) [y${ALL}](https://b.test)`, `![${ALL}a](https://a.test/p.png)`, `\`${ALL}\` **${ALL}b**`, `\`\`\`\n${ALL}\n\`\`\``, `\`\`\`answer\nI ${ALL}am\n\`\`\``,
    `|${ALL}h|\n|-|\n|${ALL}c|`, `[z](https://a.test/${ALL}q) <https://a.test/${ALL}r>`, `<div ${ALL}>\n\n[t](https://a.test "${ALL}")`, `- [x] ${ALL}\n\n> # ${ALL}h`, `${ALL}${'x'.repeat(50_001)}`,
  ])('none of them reaches the screen or the copy: %#', (text) => {
    for (const drafts of [false, true]) {
      expect(show(text, { drafts }).innerHTML).not.toMatch(CONTROLS);
      expect(plain(text, { drafts })).not.toMatch(CONTROLS);
    }
  });

  it('left-to-right and right-to-left marks stay', () => {
    expect(plain('a\u200E\u200Fb')).toBe('a\u200E\u200Fb');
  });

  it('an address still arriving stays text when one of them is in it', () => {
    expect(links(show('see https://a.te\u202Est', { live: true }))).toHaveLength(0);
  });

  it.each(['my_long_name = other_long_name\n'.repeat(400), 'a__b '.repeat(1100), 'é_1 '.repeat(1100)])('underscores inside words are not marks: %#', (body) => {
    expect(show(`**b**\n\n\`\`\`\n${body}\`\`\``).querySelector('strong')).toBeTruthy();
  });

  it.each(['linkedin.com →', 'linkedin.com ↗', '→ linkedin.com', 'linkedin.com 👉', '$linkedin.com+'])('the label %j names a site', (label) => {
    expect(linkOf('https://evil.test', label)!.warn).toBe('goes');
    expect(linkOf('https://linkedin.com', label)!.warn).toBeNull();
  });
});

describe('what ends a bidi run, and a long snake_case block', () => {
  // Every Bidi_Class B and S character but newline, return and tab; and U+2028 and form feed.
  const BREAKS = ['\u000B', '\u000C', '\u001C', '\u001D', '\u001E', '\u001F', '\u0085', '\u2028', '\u2029'];

  it.each(BREAKS)('%j is a space on screen and copied, wherever it is typed', (ch) => {
    for (const text of [`a${ch}b`, `[a${ch}b](https://a.test/x)`, `\`\`\`answer\na${ch}b\n\`\`\``, `| h |\n|-|\n| a${ch}b |`]) {
      expect(show(text, { drafts: true }).innerHTML).not.toContain(ch);
      expect(plain(text, { drafts: true })).not.toContain(ch);
    }
    expect(plain(`a${ch}b`)).toBe('a b');
  });

  it('a line break inside a link label or an image alt does not break the line', () => {
    const c = show('[LinkedIn\nא](https://evil.test/a) [x <i\ny> z](https://a.test) [![a\nb](https://i.test/p)](https://a.test) ![c\nd](https://a.test/p)');
    for (const a of links(c)) {
      expect(a.querySelector('br')).toBeNull();
      expect(a.firstElementChild!.className).toContain('whitespace-normal');
    }
    expect(links(c)[0].textContent).toBe('LinkedIn א');
    expect(c.querySelector('.lucide-image-off')!.parentElement!.className).toContain('whitespace-normal');
  });

  it('a long snake_case block keeps the draft card', () => {
    const text = `\`\`\`py\n${'my_long_name = other_long_name\n'.repeat(260)}\`\`\`\n\n\`\`\`answer\nI would.\n\`\`\``;
    expect(card(show(text, { drafts: true }))).toEqual(['I would.']);
  });

});

describe('the caps', () => {
  const L = 20_000;
  /** `head`, then `unit` up to the length cap, ending on a letter. */
  const fill = (head: string, unit: string) => `${(head + unit.repeat(Math.ceil(L / unit.length))).slice(0, L - 1)}z`;
  const read = (text: string) => JSON.stringify(lex(text)).includes('"type":"strong"');
  const under = (ms: number, text: string) => {
    const from = performance.now();
    lex(text);
    expect(performance.now() - from).toBeLessThan(ms);
  };

  it.each<[string, number]>([['_x ', 996], ['__x ', 498], ['*x ', 996], ['~x ', 996]])('1,000 marking characters are read and more are not: %j', (unit, n) => {
    expect(read(`**b** ${unit.repeat(n)}`)).toBe(true); // "**b**" holds 4
    expect(read(`**b** ${unit.repeat(n + 1)}`)).toBe(false);
  });

  it.each([1, 2, 4, 24])('openers of %i marks up to the cap are read in under 2 s', (k) => {
    for (const mark of ['_', '*', '~']) {
      for (const unit of ['ab ', 'a_b ']) {
        const text = fill(`**b** ${`${mark.repeat(k)}x `.repeat(Math.floor(990 / k))}`, unit);
        expect(read(text), `${mark}${unit}`).toBe(true);
        under(2000, text);
      }
    }
  }, 60_000);

  it.each(['- ', '> ', '>', '1. ', '12) ', '+ ', '* ', '  - > '])('a line opens 40 lists or quotes at most: %j', (unit) => {
    const marks = (unit.match(/[-+*>]|\d+[.)]/g) ?? []).length;
    const at = (n: number) => `a\n${unit.repeat(n)}**b**`;
    expect(read(at(40 / marks))).toBe(true);
    expect(read(at(40 / marks + 1))).toBe(false);
  });

  it('marks inside a line do not open lists', () => {
    expect(read(`a ${'- > '.repeat(60)}**b**`)).toBe(true);
  });

  it.each([`${'1. '.repeat(150)}\n`, `${'- '.repeat(1000)}\n`])('a deeply opened list is quick: %#', (head) => under(1000, fill(head, '<|\n')));

  it('the deepest list read is quick', () => under(2000, fill(`${'- '.repeat(40)}\n`, 'a\n')));

  const table = (columns: number, rows: number) => `${'|a'.repeat(columns)}|\n${'|-'.repeat(columns)}|\n${'b\n'.repeat(rows)}`;
  const tables = (text: string) => show(text).querySelectorAll('table').length;

  it('a table of 5,000 cells is drawn and one row more is as typed', () => {
    expect(tables(table(50, 99))).toBe(1);
    expect(tables(table(50, 100))).toBe(0);
    expect(show(table(50, 100)).textContent).toContain('|-|-|');
  });

  it('the cells of all of a message\'s tables count, and none is built once over', () => {
    expect(tables(`${table(50, 59)}\n${table(50, 39)}`)).toBe(2);
    expect(tables(`${table(50, 59)}\n${table(50, 40)}\n${table(1, 1)}`)).toBe(1);
  });

  it('a small source cannot make many cells', () => {
    under(500, table(125, 250));
    expect(show(table(125, 250)).querySelectorAll('td')).toHaveLength(0);
  });

  it('a refused table is not measured again and again', () => {
    under(250, fill('', '-|\n'));
  });
});
