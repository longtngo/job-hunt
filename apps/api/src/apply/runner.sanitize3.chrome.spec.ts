// Sanitize round 3 on real headless Chrome behind the gate: the resume in one slot (C1), a file the agent cannot attach
// stops the run (C2), labels without the required mark and "Resume" for a generic file label (L1, L3).
import { describe, expect, it } from 'vitest';
import type { ApplyRunner } from './runner';
import { NE, OK_PAGE } from './test/forms';
import { posts, withRunner } from './test/host';

const T = 60_000;
const page = (inner: string, button = 'Submit') => ({ html: `<form method=post action=/done enctype=multipart/form-data>${inner}<button type=submit>${button}</button></form>` });
const filesOf = (r: ApplyRunner) => r.page?.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].map((i) => i.files?.length ?? 0));

describe('the resume goes to one slot (C1)', () => {
  const docs = '<h3>Resume &amp; Documents</h3><label for=r>Resume *</label><input id=r type=file name=r><label for=t>Transcript</label><input id=t type=file name=t><label for=w>Writing sample</label><input id=w type=file name=w><button type=button>Attach</button><input type=file name=extra id=extra>';
  it('Resume & Documents: only the Resume slot gets the file', withRunner({ '/p': page(NE + docs), '/done': { html: OK_PAGE } }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(await filesOf(runner)).toEqual([1, 0, 0, 0]);
  }), T);
});

describe('a file the agent cannot attach stops the run (C2)', () => {
  const portfolio = '<label for=pf>Portfolio *</label><input id=pf type=file name=pf required>';
  it('a required Portfolio file: stopped needs-file, nothing sent, the label in the step', withRunner({ '/p': page(NE + portfolio), '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(h.steps).toContainEqual({ kind: 'bad', text: "This form asks for a file the agent can't attach: Portfolio. Nothing was sent. Open the post in your browser to finish." });
    expect(posts(f)).toEqual([]);
  }), T);
  it('an optional Portfolio file is skipped and the form goes on', withRunner({ '/p': page(NE + portfolio.replace(' required', '').replace(' *', '')), '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.calls).toContain('submitted');
  }), T);
});

describe('labels in review (L1, L3)', () => {
  it('a trailing required mark is not part of the label; a generic file label reads Resume', withRunner({
    '/p': page('<label for=n>Full name *</label><input id=n name=n required><label for=e>Email (required)</label><input id=e name=e type=email required><h3>Resume</h3><label for=cv>Select files</label><input id=cv type=file name=cv>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review?.fields.map((x) => [x.label, x.value])).toEqual([['Full name', 'Ada Lovelace'], ['Email', 'ada@x.io'], ['Resume', 'resume.pdf']]);
  }), T);
});

describe('a form with no email or file input (L5)', () => {
  it('name, phone and SSN: the form is read and the SSN asked, not "no Apply button"', withRunner({
    '/p': page('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p><label for=s>SSN *</label><input id=s name=s required>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(h.state).toEqual({ s: 'waiting', turn: 'question' });
    expect(runner.snapshot().questions.map((q) => q.label)).toEqual(['SSN *']);
  }), T);
});
