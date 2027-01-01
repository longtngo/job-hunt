// The runner on real headless Chrome behind the gate, over ATS-shaped pages: the Apply control, radios, files (the resume
// goes to one slot; a file it cannot attach stops the run), labels in review, a form with no email or file input, a footer
// newsletter, a character counter, voluntary answers never remembered. The pages are the reviewers' shapes.
import type { SavedAnswer } from '@jh/shared';
import type { LanguageModel } from 'ai';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import type { ApplyRunner } from './runner';
import { savedKey } from '../fill/saved-answers';
import { type Forms, NE, OK_PAGE } from '../fill/test/forms';
import { answering, type FakeHost, posts, withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit') => `<form method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
const single = { html: form('/done') };
const page = (inner: string, button = 'Submit') => ({ html: `<form method=post action=/done>${inner}<button type=submit>${button}</button></form>` });
/** A page whose form posts multipart, as a file input needs. */
const filePage = (inner: string, button = 'Submit') => ({ html: `<form method=post action=/done enctype=multipart/form-data>${inner}<button type=submit>${button}</button></form>` });
const filesOf = (r: ApplyRunner) => r.page?.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].map((i) => i.files?.length ?? 0));

describe('the Apply control', () => {
  it('Apply with LinkedIn is never clicked while Apply now is there', withRunner({
    '/p': { html: '<a href=/li>Apply with LinkedIn</a> <a href=/single>Apply now</a>' },
    '/single': single,
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(h.steps.map((s) => s.text)).toContain('Clicked Apply now');
    expect(f.log.map((l) => l.url)).not.toContain('/li');
  }), T);

  it('a page with only Apply with LinkedIn stops no-apply without a click', withRunner({
    '/p': { html: '<a href=/li>Apply with LinkedIn</a>' },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(h.steps.map((s) => s.text).filter((t) => t.startsWith('Clicked'))).toEqual([]);
    expect(f.log.map((l) => l.url)).not.toContain('/li');
  }), T);
});

describe('a radio under text-transform', () => {
  it('the option is picked whatever the label looks like', withRunner({
    '/p': { html: form('/done', NE + '<fieldset><legend>Are you authorized to work in the US?</legend><label style="text-transform:uppercase"><input type=radio name=auth value=y>Yes</label><label style="text-transform:uppercase"><input type=radio name=auth value=n>No</label></fieldset>') },
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(await runner.page?.locator('input[value=y]').isChecked()).toBe(true);
    expect(h.steps.map((s) => s.text).filter((t) => t.endsWith('was not ready'))).toEqual([]);
  }), T);
});

describe('files: the resume is attached', () => {
  const gh = '<fieldset><legend>Resume/CV <span>*</span></legend><button type=button>Attach</button><input type=file name=resume id=resume_file required></fieldset>';
  const wd = '<h3>Resume</h3><label for=cv>Select files</label><input id=cv type=file name=cv>';
  for (const [name, inner] of [['Greenhouse', gh], ['Workday', wd]] as const)
    it(`${name}: the resume is attached`, withRunner({ '/p': page(NE + inner), '/done': { html: OK_PAGE } }, { stop: 'always' }, async ({ f, h, runner }) => {
      const prof = h.host.profile;
      h.host.profile = () => ({ ...prof(), resumeSource: 'general' });
      const logged = vi.spyOn(Logger.prototype, 'log');
      void runner.run(f.url('/p'));
      await h.until('review');
      expect(logged.mock.calls.map(([m]) => m).filter((m) => (m as { event?: string }).event === 'resume-source')).toEqual([{ event: 'resume-source', source: 'general' }]);
      logged.mockRestore();
      expect(await runner.page?.evaluate(() => document.querySelector<HTMLInputElement>('input[type=file]')?.files?.length)).toBe(1);
      expect(runner.snapshot().review?.fields.map((x) => x.value)).toContain('resume.pdf');
      // The run record holds the file's name, never the file.
      runner.approve();
      await vi.waitFor(() => expect(h.records.flatMap((r) => r.fields ?? []).find((x) => x.label === 'Resume')?.value).toBe('resume.pdf'), { timeout: 20_000 });
    }), T);
});

describe('ATS shapes', () => {
  it('Lever: the radio group is labelled by its question and the profile answers it', withRunner({
    '/p': page(NE + '<div class=custom><div class=application-label>Are you currently authorized to work in the US?<span class=required>✱</span></div><ul><li><label><input type=radio name=a value=Yes required><span>Yes</span></label></li><li><label><input type=radio name=a value=No><span>No</span></label></li></ul></div>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Are you currently authorized to work in the US?', value: 'Yes', source: 'profile' });
  }), T);

  it('"Years of experience *" with no required attribute is asked, not skipped', withRunner({
    '/p': { html: `<form method=post action=/done novalidate>${NE}<label for=y>Years of experience *</label><input id=y name=y><button type=submit>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => [q.label, q.required])).toEqual([['Years of experience *', true]]);
  }), T);

  it('Ashby: a Yes/No button pair is a review with a note, whatever the policy', withRunner({
    '/p': page(NE + '<div><label for=q9>Are you authorized to work in the United States?</label><div id=q9 class=yesno><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q9 required></div>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never', reviewAt: 'end' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review).toMatchObject({ reason: 'unread', unread: ['Are you authorized to work in the United States?'] });
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('a form loaded over a POST (Ashby)', () => {
  // Ashby's application tab is a shell that POSTs a GraphQL query for the form, then autosaves each change. Before the gate
  // let an untouched query through, the page showed "Application submission is unavailable" and the run found no form.
  const SHELL = `<div id=app>Loading</div><script>
fetch('/gql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'ApiJobPosting', variables: {}, query: 'query ApiJobPosting { x }' }) })
  .then((r) => r.json())
  .then((j) => {
    document.getElementById('app').innerHTML = j.html;
    document.querySelectorAll('input').forEach((i) => i.addEventListener('change', () => fetch('/autosave', { method: 'POST', body: i.value })));
  })
  .catch(() => (document.getElementById('app').textContent = 'Application submission is unavailable at this time, please try again later.'));
</script>`;

  it('the form renders and is filled; the autosave of a filled value never leaves', withRunner({
    '/ashby': { html: SHELL },
    '/gql': { html: JSON.stringify({ html: form('/done') }), contentType: 'application/json' },
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/ashby'));
    await h.until('review');
    expect(await runner.page?.inputValue('#em')).toBe('ada@x.io');
    expect(posts(f)).toEqual(['POST /gql']);
  }), T);
});

describe('voluntary answers are not remembered', () => {
  it('answer with remember on a voluntary question is not offered to remember()', withRunner({
    '/p': page(NE + '<label for=g>Gender</label><select id=g name=g><option value="">Select</option><option>Male</option><option>Female</option></select>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect(q).toMatchObject({ reason: 'voluntary', rememberable: false });
    const remember = vi.fn();
    runner.answer({ fieldId: q.fieldId, value: 'Male', remember: true }, remember);
    expect(remember).not.toHaveBeenCalled();
  }), T);
});

describe('a resume input styled away (Ashby)', () => {
  // Ashby: "Autofill from resume" is an unlabeled hidden file input; the Resume field's own input is 1 px behind an
  // "Upload File" button, with a <label for>. The reader used to drop both as invisible, so no resume went.
  const SHOWN_AWAY = 'position:absolute;width:1px;height:1px;overflow:hidden';
  it('the resume goes to the labeled 1 px input, never to the unlabeled autofill one', withRunner({
    '/p': filePage(`<div>Autofill from resume <button type=button>Upload file</button><input type=file style="${SHOWN_AWAY}"></div>` + NE +
      `<label for=_systemfield_resume>Resume *</label><div><button type=button>Upload File</button> or drag and drop here<input type=file id=_systemfield_resume style="${SHOWN_AWAY}"></div>`),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(await filesOf(runner)).toEqual([0, 1]);
    expect(runner.snapshot().review?.fields.map((x) => [x.label, x.value])).toContainEqual(['Resume', 'resume.pdf']);
  }), T);
});

describe('the resume goes to one slot', () => {
  const docs = '<h3>Resume &amp; Documents</h3><label for=r>Resume *</label><input id=r type=file name=r><label for=t>Transcript</label><input id=t type=file name=t><label for=w>Writing sample</label><input id=w type=file name=w><button type=button>Attach</button><input type=file name=extra id=extra>';
  it('Resume & Documents: only the Resume slot gets the file', withRunner({ '/p': filePage(NE + docs), '/done': { html: OK_PAGE } }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(await filesOf(runner)).toEqual([1, 0, 0, 0]);
  }), T);
});

describe('a file the agent cannot attach stops the run', () => {
  const portfolio = '<label for=pf>Portfolio *</label><input id=pf type=file name=pf required>';
  it('a required Portfolio file: stopped needs-file, nothing sent, the label in the step', withRunner({ '/p': filePage(NE + portfolio), '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(h.steps).toContainEqual({ kind: 'bad', text: "This form asks for a file the agent can't attach: Portfolio. Nothing was sent. Open the post in your browser to finish." });
    expect(posts(f)).toEqual([]);
  }), T);
  it('an optional Portfolio file is skipped and the form goes on', withRunner({ '/p': filePage(NE + portfolio.replace(' required', '').replace(' *', '')), '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.calls).toContain('submitted');
  }), T);
});

describe('a saved resume that is gone from disk (backlog 246)', () => {
  const optional = '<label for=cv>Resume</label><input id=cv type=file name=cv>';
  /** The profile's file cannot be read; `name` is the one it stores. */
  const run = (name: string | null, check: (t: { f: Forms; h: FakeHost }) => void) =>
    withRunner({ '/p': filePage(NE + optional), '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
      const prof = h.host.profile;
      h.host.profile = () => ({ ...prof(), resume: null, resumeName: name });
      await runner.run(f.url('/p'));
      check({ f, h });
    });

  it('stops the run, even on an optional field: no application goes without the resume', run('resume.pdf', ({ f, h }) => {
    expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(h.steps).toContainEqual({ kind: 'bad', text: 'Your saved resume is missing. Nothing was sent.' });
    expect(posts(f)).toEqual([]);
  }), T);
  it('with no file stored at all, the optional field is skipped and the form goes on', run(null, ({ h }) => {
    expect(h.calls).toContain('submitted');
  }), T);
});

describe('labels in review', () => {
  it('a trailing required mark is not part of the label; a generic file label reads Resume', withRunner({
    '/p': filePage('<label for=n>Full name *</label><input id=n name=n required><label for=e>Email (required)</label><input id=e name=e type=email required><h3>Resume</h3><label for=cv>Select files</label><input id=cv type=file name=cv>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review?.fields.map((x) => [x.label, x.value])).toEqual([['Full name', 'Ada Lovelace'], ['Email', 'ada@x.io'], ['Resume', 'resume.pdf']]);
  }), T);
});

describe('a form with no email or file input', () => {
  it('name, phone and SSN: the form is read and the SSN asked, not "no Apply button"', withRunner({
    '/p': filePage('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p><label for=s>SSN *</label><input id=s name=s required>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(h.state).toEqual({ s: 'waiting', turn: 'question' });
    expect(runner.snapshot().questions.map((q) => q.label)).toEqual(['SSN *']);
  }), T);
});

describe('one resume goes to one required file field', () => {
  it('Resume * and CV * both required: the second gets no file, so the run stops needs-file with nothing sent', withRunner({
    '/p': filePage(NE + '<label for=r>Resume *</label><input id=r type=file name=r required><label for=c>CV *</label><input id=c type=file name=c required>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(h.steps.some((s) => s.text.includes("can't attach: CV"))).toBe(true);
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('a footer newsletter beside Apply', () => {
  it('Apply is clicked and the newsletter is never posted', withRunner({
    '/job': { html: "<h1>Engineer</h1><button type=button onclick=\"location='/apply'\">Apply now</button><footer><form method=post action=/news><label for=n>First name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><button type=submit>Subscribe</button></form></footer>" },
    '/news': { html: '<p>Subscribed.</p>' },
    '/apply': { html: '<form method=post action=/done><label for=fn>Full name *</label><input id=fn name=fn><label for=em>Email *</label><input id=em name=em type=email><button type=submit>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/job'));
    expect(f.log.some((l) => l.url === '/apply')).toBe(true);
    expect(posts(f)).toEqual(['POST /done']);
    expect(posts(f)).not.toContain('POST /news');
  }), 60_000);
});

describe('a live character counter in the label', () => {
  it('the essay keeps its source essay-edited and its review label has no counter', withRunner({
    '/p': { html: `<form method=post action=/done>${NE}<label for=w id=l>Why us? (0/500) *</label><textarea id=w name=w required oninput="document.getElementById('l').textContent='Why us? ('+this.value.length+'/500) *'"></textarea><button type=submit>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, { stop: 'never', reviewAt: 'page', firstForEmployer: () => true }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await answering(h, runner, 'review', 'a long answer here', 25_000);
    expect(runner.snapshot().review?.fields).toContainEqual(expect.objectContaining({ label: 'Why us?', value: 'a long answer here', source: 'essay-edited' }));
  }), 60_000);
});

describe('saved answers by meaning (backlog 28)', () => {
  const PAY = 'What base salary do you expect (USD)?';
  const SPOUSE = "Spouse's employer";
  const sv = (question: string, answer: string): SavedAnswer => ({ id: 1, key: savedKey(question), question, answer, uses: 0, lastUsedOn: null, secret: false });
  /** applyMap would name saved answer 0 for the pay field, and answers nothing else. */
  const byIndex = (prompts: string[]): Models => {
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      prompts.push(JSON.stringify(o.prompt));
      const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"What base salary/.exec(JSON.stringify(o.prompt))?.[1];
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value: 'ignored', basis: 'saved', essay: false, saved: 0 }] : [] }) }] };
    } }) } as unknown as Models;
  };
  const sent: string[] = [];
  it('a reworded pay question is asked, and neither it nor the saved salary is told to the AI', withRunner({
    '/p': page(NE + `<label for=pay>${PAY}</label><input id=pay name=pay><label for=ed>Favourite editor</label><input id=ed name=ed>`),
    '/done': { html: OK_PAGE },
  }, { stop: 'always', saved: [sv('Expected base salary (USD)', '150000')], models: byIndex(sent) }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => [q.label, q.reason])).toEqual([[PAY, 'salary']]);
    expect(sent.join()).toContain('Favourite editor'); // the call was made
    expect(sent.join()).not.toMatch(/base salary|150000/i);
  }), T);
  it('I10: an asked pay or other-person question takes your answer after the re-resolve', withRunner({
    '/p': page(NE + `<label for=pay>${PAY}</label><input id=pay name=pay required><label for=sp>${SPOUSE}</label><input id=sp name=sp required>`),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => [q.label, q.reason])).toEqual([[PAY, 'salary'], [SPOUSE, 'required']]);
    await answering(h, runner, 'review', '130000');
    const got = runner.snapshot().review?.fields.filter((x) => x.label === PAY || x.label === SPOUSE).map((x) => [x.label, x.value, x.source]);
    expect(got).toEqual([[PAY, '130000', 'asked'], [SPOUSE, '130000', 'asked']]);
  }), T);
});
