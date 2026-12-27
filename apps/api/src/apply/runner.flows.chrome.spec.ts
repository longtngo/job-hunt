// The runner's agent path over the catalogs' multi-page and outcome fixtures (correctness "Forward controls", "After a
// release"), on real headless Chrome behind the gate. `never` unless a test says otherwise.
import { describe, expect, it, vi } from 'vitest';
import type { ApplyStop } from '@jh/shared';
import type { LanguageModel } from 'ai';
import { fakeModels, type Models } from '../ai/models';
import { ApplyRunner as ApplyRunnerClass, type ApplyRunner, looksFinal, needsReview } from './runner';

const ApplyRunnerProto = ApplyRunnerClass.prototype as unknown as { settle: () => Promise<void> };
import { ind, NE, OK_PAGE, until } from './test/forms';
import { posts, withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit', extra = '') => `<form method=post action=${action}${extra}>${inner}<button type=submit>${button}</button></form>`;
const HIDDEN_FN = '<input type=hidden name=fn value=Ada>';
const PHONE = '<label for=ph>Phone</label><input id=ph name=ph type=tel>';
const RADIOS = '<fieldset><legend>Are you authorized to work in the US?</legend><label><input type=radio name=auth value=y>Yes</label><label><input type=radio name=auth value=n>No</label></fieldset>';

describe('runner flows (correctness catalog)', () => {
  it('multi: two pages moved on, page 3 released as a review step, submitted', withRunner({
    '/multi/1': { html: form('/multi/2', ind(1, 3) + NE, 'Next') },
    '/multi/2': { html: form('/multi/3', ind(2, 3) + RADIOS + HIDDEN_FN, 'Next') },
    '/multi/3': { html: `<form method=post action=/done>${ind(3, 3)}<p>Review</p>${HIDDEN_FN}<button>Apply</button></form>` },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/multi/1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(h.submitted?.confirmation).toBe('Thank you! Your application has been received.');
    expect(posts(f)).toEqual(['POST /multi/2', 'POST /multi/3', 'POST /done']);
    expect(f.log.find((l) => l.url === '/multi/3')?.body).toContain('auth=y');
    expect(h.steps.filter((s) => s.kind === 'sent').map((s) => s.text)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Sent POST 127\.0\.0\.1:\d+\/multi\/2 \(200\)$/), expect.stringMatching(/\/done \(200\)$/)]),
    );
    expect(h.steps.map((s) => s.text)).toContain('Review page: released under the policy');
    expect(runner.snapshot().page).toBe(3);
  }), T);

  it('ms-session: review step, then submitted on a body with only the session token', withRunner({
    '/ms/1': { html: form('/ms/2', ind(1, 2) + NE, 'Next') },
    '/ms/2': { html: '<p>Review your application</p><form method=post action=/done><input type=hidden name=csrf value=t0k3n><button>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/ms/1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /ms/2', 'POST /done']);
  }), T);

  it('ms-submit: a page-1 "Submit" moves on, then submitted', withRunner({
    '/ms-submit/1': { html: form('/ms-submit/2', NE, 'Submit') },
    '/ms-submit/2': { html: form('/done', PHONE + HIDDEN_FN, 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/ms-submit/1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /ms-submit/2', 'POST /done']);
    expect(f.log.find((l) => l.url === '/done')?.body).toContain('ph=5550100');
  }), T);

  it('refs: moved on twice, then submitted', withRunner({
    '/refs/1': { html: form('/refs/2', ind(1, 3) + '<p>Reference 1</p>' + NE, 'Next') },
    '/refs/2': { html: form('/refs/3', ind(2, 3) + '<p>Reference 2</p>' + NE, 'Next') },
    '/refs/3': { html: form('/done', PHONE + HIDDEN_FN, 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/refs/1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /refs/2', 'POST /refs/3', 'POST /done']);
    expect(h.steps.filter((s) => s.text === 'Next page')).toHaveLength(2);
  }), T);

  it('valid: two releases per URL+form, then waiting no-move; never submitted', withRunner({
    '/valid': (q) => ({
      html: `<p>Thank you for considering a career at Acme.</p>${q.method === 'POST' ? '<p>Phone is invalid</p>' : ''}${form('/valid')}`,
    }),
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/valid'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'no-move' });
    expect(posts(f)).toEqual(['POST /valid', 'POST /valid']);
    expect(h.calls).not.toContain('submitted');
  }), T);

  it('upload (I11): two file inputs, only Resume is set, with the 3000-byte resume', withRunner({
    '/upload': { html: form('/done', `<label for=r>Resume</label><input type=file id=r name=r><label for=t>Transcript</label><input type=file id=t name=t>${NE}`, 'Submit', ' enctype=multipart/form-data') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/upload'));
    expect(h.calls.at(-1)).toBe('submitted');
    const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
    expect(body).toMatch(/name="r"; filename="resume\.pdf"/);
    expect(body).toMatch(/name="t"; filename=""/);
    expect(body).toContain('r'.repeat(3000));
    expect(body.length).toBeLessThan(3600);
  }), T);

  it('single-unsure: the Cover letter is drafted into the form, no question; review reason answered (a check), approve, submitted', withRunner({
    '/single': { html: '<h1>Thank you for your interest in Acme!</h1>' + form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, { stop: 'unsure', models: fakeModels() }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/single'));
    await h.until('review');
    expect(h.calls).not.toContain('waiting');
    expect(h.steps.find((s) => s.text.startsWith('Drafting'))).toMatchObject({ kind: 'now', text: 'Drafting 1 answer', sub: 'Cover letter' });
    expect(await runner.page?.inputValue('#c')).toBe('Fake essay draft.');
    const review = runner.snapshot().review;
    expect(review).toMatchObject({ page: 1, final: true, reason: 'answered', answered: 0, guessed: 1 });
    expect(review?.fields).toEqual(expect.arrayContaining([{ page: 1, label: 'Cover letter', value: 'Fake essay draft.', source: 'drafted' }, { page: 1, label: 'Full name', value: 'Ada Lovelace', source: 'profile' }]));
    expect(posts(f)).toEqual([]);
    runner.approve();
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('c=Fake+essay+draft.');
  }), T);

  it('an essay whose draft fails is asked with an empty box; your answer goes as essay-edited', withRunner({
    '/single': { html: '<h1>Thank you for your interest in Acme!</h1>' + form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, { stop: 'unsure' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/single'));
    await h.until('waiting');
    const qs = runner.snapshot().questions;
    expect(qs.map((q) => [q.label, q.kind, q.draft])).toEqual([['Cover letter', 'essay', null]]);
    expect(() => runner.answer({ fieldId: 'nope', value: 'x' }, () => undefined)).toThrow('not asked');
    const remembered: unknown[] = [];
    runner.answer({ fieldId: qs[0].fieldId, value: 'I build things.', remember: true }, (...a) => remembered.push(a));
    expect(remembered).toEqual([['Cover letter', 'I build things.', true]]);
    await h.until('review');
    expect(runner.snapshot().review?.fields).toEqual(expect.arrayContaining([{ page: 1, label: 'Cover letter', value: 'I build things.', source: 'essay-edited' }]));
    runner.approve();
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  it('a choice answer that is no option is asked again', withRunner({
    '/q': { html: form('/done', NE + '<label for=s>Shirt size</label><select id=s name=s required><option value="">Pick</option><option>Small</option><option>Large</option></select>') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/q'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect(q).toMatchObject({ label: 'Shirt size', kind: 'choice', reason: 'required' });
    runner.answer({ fieldId: q.fieldId, value: 'Huge' }, () => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect(runner.snapshot().questions.map((x) => x.label)).toEqual(['Shirt size']);
    runner.answer({ fieldId: q.fieldId, value: 'small' }, () => undefined);
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('s=Small');
  }), T);

  it('noconf: a send with no confirmation is confirm, and the page is closed', withRunner({
    '/noconf-form': { html: form('/noconf') },
    '/noconf': { html: '<p>Done.</p>' },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/noconf-form'));
    expect(h.state).toEqual({ s: 'confirm' });
    expect(runner.page?.isClosed()).toBe(true);
    expect(posts(f)).toEqual(['POST /noconf']);
  }), T);

  it('two essays: one Drafting step, both written into the form as drafted; nothing asked', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=w>Why Acme?</label><textarea id=w name=w></textarea>', 'Submit application') },
  }, { stop: 'unsure', models: fakeModels() }, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('review');
    expect(h.steps.filter((s) => s.text.startsWith('Drafting'))).toEqual([expect.objectContaining({ kind: 'now', text: 'Drafting 2 answers', sub: 'Cover letter, Why Acme?' })]);
    expect([await runner.page?.inputValue('#c'), await runner.page?.inputValue('#w')]).toEqual(['Fake essay draft.', 'Fake essay draft.']);
    expect(runner.snapshot().review?.fields.filter((x) => x.source === 'drafted').map((x) => x.label)).toEqual(['Cover letter', 'Why Acme?']);
  }), T);

  const limitPrompts: string[] = [];
  it('maxlength: the prompt is told the limit; a draft over it is asked with the draft and the limit, never cut', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c maxlength=5></textarea><label for=w>Why Acme?</label><textarea id=w name=w maxlength=400></textarea>', 'Submit application') },
  }, { stop: 'unsure', models: essayCapture(limitPrompts) }, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('waiting');
    expect(limitPrompts.map((p) => p.match(/at most (\d+) characters/)?.[1]).sort()).toEqual(['400', '5']);
    expect(runner.snapshot().questions).toEqual([expect.objectContaining({ label: 'Cover letter', draft: 'Fake essay draft.', context: 'The form takes at most 5 characters; this draft has 17. Shorten it.' })]);
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Short' }, () => undefined);
    await h.until('review');
    expect([await runner.page?.inputValue('#c'), await runner.page?.inputValue('#w')]).toEqual(['Short', 'Fake essay draft.']);
  }), T);

  it('an asked essay redrafted: Take control keeps its draft readable, the questions go', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
  }, { stop: 'unsure', models: essayCapture([], 1) }, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect(q.draft).toBeNull();
    await runner.draftAgain(q.fieldId);
    expect(runner.snapshot().drafts).toEqual([]);
    runner.takeControl();
    expect(runner.snapshot().questions).toEqual([]);
    expect(runner.snapshot().drafts).toEqual([{ label: 'Cover letter', text: 'Fake essay draft.' }]);
  }), T);

  const essayPrompts: string[] = [];
  it('draftAgain with your edit rewrites it; your text unchanged from the draft, or blank, asks for a fresh draft', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
  }, { models: essayCapture(essayPrompts, 1) }, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    await runner.draftAgain(q.fieldId, 'I was laid off by UniUni.');
    expect(essayPrompts.at(-1)).toContain('<their-answer>\nI was laid off by UniUni.\n</their-answer>');
    for (const mine of [runner.snapshot().questions[0].draft ?? '', '  ', undefined]) {
      await runner.draftAgain(q.fieldId, mine);
      expect(essayPrompts.at(-1)).toMatch(/^Draft an answer/);
    }
  }), T);

  it('a blank question (skip) stops for review under never, reason skipped; draftAgain redrafts essays only', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
  }, { models: essayCapture([], 1) }, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    q.draft = null;
    await runner.draftAgain(q.fieldId);
    expect(runner.snapshot().questions[0].draft).toBe('Fake essay draft.');
    await expect(runner.draftAgain('nope')).rejects.toThrow('not an essay');
    expect(() => runner.answer({ fieldId: q.fieldId }, () => undefined)).toThrow('Write an answer');
    runner.answer({ fieldId: q.fieldId, skip: true }, () => undefined);
    await h.until('review');
    expect(runner.snapshot().review).toMatchObject({ reason: 'skipped' });
    expect(runner.snapshot().review?.fields.map((x) => x.label)).toEqual(['Full name', 'Email']);
    expect(posts(f)).toEqual([]);
  }), T);

  it('Stop while a question waits: run returns, stopped by-you, nothing sent', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>') },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/single'));
    await h.until('waiting');
    runner.stop();
    await done;
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(() => runner.answer({ fieldId: '1', value: 'x' }, () => undefined)).toThrow();
    expect(posts(f)).toEqual([]);
  }), T);

  it('not-ready: a field that cannot be filled twice is the user\'s turn; the hostile label is kept verbatim; other fields still filled', withRunner({
    '/ro': { html: form('/done', NE + '<label for=n>-Your $nick|[name]*</label><input id=n name=n required readonly>') },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/ro'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect(q.label).toBe('-Your $nick|[name]*');
    runner.answer({ fieldId: q.fieldId, value: 'Ada' }, () => undefined);
    await done;
    expect(h.state).toEqual({ s: 'waiting', turn: 'not-ready' });
    expect(h.steps.filter((x) => x.text === '-Your $nick|[name]* was not ready')).toHaveLength(2);
    expect(await runner.page?.inputValue('#em')).toBe('ada@x.io');
    expect(posts(f)).toEqual([]);
  }), T);

  it('no forward control: waiting stuck, nothing sent', withRunner({ '/nobtn': { html: `<form method=post action=/done>${NE}</form>` } }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/nobtn'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'stuck' });
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('runner entry guards', () => {
  it('a late redirect (after the first settle) is followed before deciding no Apply', withRunner({
    '/late': { html: "<p>Loading</p><script>setTimeout(()=>location.href='/form',2500)</script>" },
    '/form': { html: form('/done') },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/late'));
    await h.until('review');
    expect(runner.page?.url()).toBe(f.url('/form'));
  }), T);

  it('an Apply that changes nothing twice is stopped no-apply', withRunner({ '/dead': { html: '<button type=button>Apply now</button>' } }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/dead'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(h.steps.filter((x) => x.text === 'Clicked Apply now')).toHaveLength(2);
    expect(f.sends()).toEqual([]);
  }), T);

  it('no Apply click after the first fill: a form replaced by an Apply link mid-fill is the user\'s turn', withRunner({
    '/swap': { html: form('/done', NE + '<label for=n>Nickname</label><input id=n name=n required readonly>') + "<script>em.oninput=()=>setTimeout(()=>document.body.innerHTML='<a href=/other>Apply now</a>',100)</script>" },
    '/other': { html: form('/done') },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/swap'));
    await h.until('waiting');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    await done;
    expect(h.state).toEqual({ s: 'waiting', turn: 'stuck' });
    expect(f.log.map((l) => l.url)).not.toContain('/other');
  }), T);

  it('an embedded form (a large iframe, no fields) is the user\'s turn, not no-apply', withRunner({
    '/emb': { html: '<iframe src=/inner style="width:600px;height:400px"></iframe>' },
    '/inner': { html: form('/done') },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/emb'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'stuck' });
  }), T);
});

/** Under `end`: positively not final (a next word and no final word), released unreviewed. */
const NOT_FINAL = ['Next', 'Continue', 'Save and continue', 'Proceed', '  NEXT  ', 'Next step', 'Continue to next page'];
/** Everything else is final: final words, a next word beside a final word, blank, unrecognised (any language). */
const FINAL = ['Submit application', 'Send', 'Apply', 'Finish', 'Complete', 'Submit and continue', 'Continue to submit', 'Review application', 'Next: submit', 'Submit for review', 'Review', 'Done', 'Confirm and continue', 'Submit', '', '   ', 'Envoyer', 'Save', 'Weiter',
  'Continue and send', 'Next: apply', 'Proceed to finish', 'Continue to complete', 'Continue to review', 'Next, done'];

describe('needsReview and looksFinal', () => {
  const p = { stop: 'never' as ApplyStop, reviewAt: 'page' as const, forward: ['Submit application'], carried: null, sources: [] as never[], skipped: false, firstForEmployer: false, aimed: false, unread: [] as string[] };
  /** The page scope's reason (what `end` carries on a page that does not look final). */
  const r = (x: Partial<Omit<Parameters<typeof needsReview>[0], 'forward'>> & { forward?: string }) => needsReview({ ...p, ...x, forward: [x.forward ?? 'Submit application'] }).review;
  it('page scope: each policy and reason, whatever the control says; nothing carried', () => {
    for (const forward of ['Submit application', 'Next']) {
      expect(r({ forward, stop: 'always' })).toBe('always');
      expect(r({ forward, stop: 'bogus' as never })).toBe('always');
      expect(r({ forward, stop: 'never' })).toBeNull();
      expect(r({ forward, stop: 'never', sources: ['guess', 'typed'] as never })).toBeNull();
      expect(r({ forward, stop: 'never', skipped: true })).toBe('skipped');
      expect(r({ forward, stop: 'never', firstForEmployer: true })).toBe('first');
      expect(r({ forward, stop: 'unsure', sources: ['profile', 'saved', 'resume-file'] as never })).toBeNull();
      for (const s of ['asked', 'essay', 'essay-edited', 'guess', 'loose', 'typed'] as const) expect(r({ forward, stop: 'unsure', sources: ['profile', s] })).toBe('answered');
      expect(r({ forward, stop: 'unsure', skipped: true, sources: ['guess'] })).toBe('skipped');
      expect(needsReview({ ...p, forward: [forward], stop: 'unsure', sources: ['guess'] }).carried).toBeNull();
      expect(needsReview({ ...p, forward: [forward], stop: 'never', carried: 'first' })).toEqual({ review: null, carried: null }); // page ignores a carry
    }
  });
  it('a field left for its AI text stops under every policy and both scopes, behind the earlier reasons', () => {
    for (const stop of ['always', 'unsure', 'never'] as const) {
      const want = stop === 'always' ? 'always' : 'aimed';
      for (const reviewAt of ['page', 'end'] as const) expect(needsReview({ ...p, stop, reviewAt, aimed: true })).toEqual({ review: want, carried: null });
      expect(needsReview({ ...p, stop, reviewAt: 'end', forward: ['Next'], aimed: true })).toEqual({ review: null, carried: stop === 'always' ? null : 'aimed' });
      expect(needsReview({ ...p, stop, reviewAt: 'end', carried: stop === 'always' ? null : 'aimed' }).review).toBe(stop === 'always' ? 'always' : 'aimed');
    }
    expect(r({ stop: 'never', aimed: true, skipped: true })).toBe('skipped');
    expect(r({ stop: 'never', aimed: true, firstForEmployer: true })).toBe('first');
    expect(r({ stop: 'unsure', aimed: true, sources: ['guess'] })).toBe('aimed');
    // neither source is an answer of yours or a guess
    expect(r({ stop: 'unsure', sources: ['aimed', 'left-blank'] as never })).toBeNull();
  });
  it('an unknown stored scope is page', () => {
    expect(needsReview({ ...p, reviewAt: 'bogus' as never, forward: ['Next'], stop: 'unsure', sources: ['guess'] })).toEqual({ review: 'answered', carried: null });
  });
  it('end scope: a page that does not look final is released whatever the policy, carrying its reason', () => {
    const e = { ...p, reviewAt: 'end' as const };
    for (const forward of NOT_FINAL) {
      expect(needsReview({ ...e, forward: [forward], stop: 'always' })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'bogus' as never })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', sources: ['guess'] })).toEqual({ review: null, carried: 'answered' });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', sources: ['profile'] })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'never', sources: ['guess'] })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'never', skipped: true })).toEqual({ review: null, carried: 'skipped' });
      // sanitize 2 A12: a control the agent could not read is reviewed under every policy and scope, and carries nothing
      const unread = ['Authorized?'];
      expect(needsReview({ ...e, forward: [forward], stop: 'never', unread })).toEqual({ review: 'unread', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', carried: 'answered', unread })).toEqual({ review: 'unread', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'always', unread })).toEqual({ review: 'always', carried: null });
      expect(needsReview({ ...p, forward: [forward], stop: 'never', unread })).toEqual({ review: 'unread', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'never', firstForEmployer: true })).toEqual({ review: 'first', carried: null }); // S4: the first application to an employer is reviewed on every page
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', carried: 'first', sources: ['guess'] })).toEqual({ review: null, carried: 'first' }); // the first carried stays
    }
  });
  it('end scope: the page that looks final is reviewed under always, or for a carried or current reason', () => {
    const e = { ...p, reviewAt: 'end' as const };
    for (const forward of FINAL) {
      expect(needsReview({ ...e, forward: [forward], stop: 'always' })).toEqual({ review: 'always', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'bogus' as never })).toEqual({ review: 'always', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'never' })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', sources: ['profile'] })).toEqual({ review: null, carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', sources: ['typed'] })).toEqual({ review: 'answered', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'never', firstForEmployer: true })).toEqual({ review: 'first', carried: null });
      for (const stop of ['unsure', 'never'] as const) expect(needsReview({ ...e, forward: [forward], stop, carried: 'skipped' })).toEqual({ review: 'skipped', carried: null });
      expect(needsReview({ ...e, forward: [forward], stop: 'unsure', carried: 'answered', skipped: true })).toEqual({ review: 'skipped', carried: null }); // the current page's reason first
    }
  });
  it('end scope: a control is not final only when every name it has reads as just moving on', () => {
    const e = { ...p, reviewAt: 'end' as const, stop: 'unsure' as const, sources: ['guess'] as never };
    expect(needsReview({ ...e, forward: ['Next', 'Continue'] })).toEqual({ review: null, carried: 'answered' });
    for (const forward of [['Continue', 'Submit application'], ['Submit application', 'Continue'], ['Next', ''], ['Next', 'Envoyer'], []])
      expect([forward, needsReview({ ...e, forward }).review]).toEqual([forward, 'answered']);
  });
  it('looksFinal', () => {
    expect(['Submit application', 'Send', 'Apply', 'Finish', 'Complete'].map(looksFinal)).toEqual([true, true, true, true, true]);
    expect(['Next', 'Continue', 'Review'].map(looksFinal)).toEqual([false, false, false]);
  });
});

describe('runner review round 1', () => {
  it('an Apply that only reloads its own post stops after 3 clicks: no-apply', withRunner({
    '/loop': { html: '<a href="/loop?again=1">Apply now</a>' },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/loop'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(h.steps.filter((x) => x.text === 'Clicked Apply now')).toHaveLength(3);
  }), T);

  it('I14: what the user typed while a question waited is kept, sent and marked typed', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/single'));
    await h.until('waiting');
    await runner.page?.fill('#fn', 'Ada B. Typed');
    await runner.page?.fill('#em', 'typed@x.io');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Letter.' }, () => undefined);
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+B.+Typed&em=typed%40x.io&c=Letter.');
    expect(h.records.at(-1)?.fields?.filter((x) => x.source === 'typed').map((x) => [x.label, x.value])).toEqual([['Full name', 'Ada B. Typed'], ['Email', 'typed@x.io']]);
  }), T);

  it('a fill that reveals fields: Phone filled, the required Visa number asked, both before the release', withRunner({
    '/cond': {
      html: form('/done', NE + RADIOS + '<div id=v hidden><label for=x>Visa number</label><input id=x name=x required>' + PHONE + '</div>', 'Submit application') +
        "<script>document.querySelectorAll('[name=auth]').forEach(r=>r.onchange=()=>v.hidden=r.value!=='y')</script>",
    },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/cond'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => q.label)).toEqual(['Visa number']);
    expect(posts(f)).toEqual([]);
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'V123' }, () => undefined);
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
    expect(body).toContain('x=V123');
    expect(body).toContain('ph=5550100');
  }), T);

  it('a step tried again (not ready) does not ask the AI again', async () => {
    let maps = 0;
    const base = fakeModels();
    const models = { ...base, applyMap: () => (maps++, base.applyMap()) };
    await withRunner({
      '/ro': { html: form('/done', NE + '<label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label><label for=n>Nickname</label><input id=n name=n required readonly>') },
    }, { models }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/ro'));
      await h.until('waiting');
      runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
      await done;
      expect(h.state).toEqual({ s: 'waiting', turn: 'not-ready' });
      expect(maps).toBe(1);
    })();
  }, T);

  it('a cached AI answer is dropped when its field\'s options change: the AI is asked again and the new option is filled', async () => {
    const calls: string[] = [];
    const hold: { r?: ApplyRunner } = {};
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    const models = { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      const text = JSON.stringify(o.prompt);
      const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Pick one\\"/.exec(text)?.[1];
      const value = text.includes('\\"C\\"') ? 'C' : 'A';
      if (id) calls.push(value); // only the calls that map the select (the revealed field makes one more call)
      // The page swaps the list while the AI works (a dependent list that reloads).
      await hold.r?.page?.evaluate(() => { document.querySelector('select')!.innerHTML = '<option>C</option><option>D</option>'; });
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value, basis: 'guess', essay: false }] : [] }) }] };
    } }) } as unknown as Models;
    await withRunner({
      '/dep': { html: form('/done', NE + '<label for=d>Pick one <select id=d name=d><option>A</option><option>B</option></select></label><label for=n>Nickname</label><input id=n name=n required><div id=m hidden><label for=k>Middle</label><input id=k name=k required readonly></div>') +
        "<script>document.querySelector('select').onchange=()=>{m.hidden=false}</script>" },
    }, { models }, async ({ f, h, runner }) => {
      hold.r = runner;
      const done = runner.run(f.url('/dep'));
      // Each answer is followed by another resolve of the page; the select's change reveals a second readonly question, so a later resolve reads the same options as the second and must not ask the AI again.
      for (const label of ['Nickname', 'Middle']) {
        await until(() => runner.snapshot().questions[0]?.label === label, `the ${label} question`);
        runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
      }
      await done;
      expect(calls).toEqual(['A', 'C']);
      expect(await runner.page?.locator('select').inputValue()).toBe('C');
    })();
  }, T);

  /** A fake applyMap: `answer(label, options)` for the fields named Country and Region in the prompt; the calls it saw are recorded. */
  const countryModels = (answer: (label: string, opts: string[]) => string | null, calls: string[][], onCall?: () => Promise<void>): Models => {
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      const text = JSON.stringify(o.prompt);
      const out = [...text.matchAll(/\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"((?:Country|Region)[^\\"]*)\\"[^}]*?\\"options\\":\[([^\]]*)\]/g)].map((m) => ({ id: m[1], label: m[2], opts: [...m[3].matchAll(/\\"([^\\"]*)\\"/g)].map((x) => x[1]) }));
      calls.push(out.map((x) => `${x.label}:${x.opts.join('|')}`));
      await onCall?.();
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: out.map((x) => ({ id: x.id, value: answer(x.label, x.opts), basis: 'guess', essay: false })) }) }] };
    } }) } as unknown as Models;
  };
  const SEL = (id: string, label: string, opts: string[]) => `<label for=${id}>${label}<select id=${id} name=${id} required><option></option>${opts.map((o) => `<option>${o}</option>`).join('')}</select></label>`;

  /** Country swaps Region's list `delay` ms after it changes; `ch` counts Country's change events (posted as ch=N). */
  const DEP = (delay: number) => ({
    '/dep2': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + SEL('b', 'Region', ['Other', 'Ontario']) + '<input type=hidden id=ch name=ch>') +
        `<script>let n=0;a.onchange=()=>{ch.value=++n;setTimeout(()=>{b.innerHTML='<option></option><option>California</option><option>Other</option>'},${delay})}</script>`,
    },
    '/done': { html: OK_PAGE },
  });
  const pickRegion = (calls: string[][]) => countryModels((label, opts) => (label === 'Country' ? 'US' : opts.includes('California') ? 'California' : 'Other'), calls);

  for (const delay of [0, 300]) {
    it(`a parent select that swaps a dependent list (after ${delay} ms): the AI answer for the old list is not sent, the field is answered again, the parent is not filled twice`, async () => {
      const calls: string[][] = [];
      await withRunner(DEP(delay), { models: pickRegion(calls) }, async ({ f, h, runner }) => {
        await runner.run(f.url('/dep2'));
        expect(h.calls.at(-1)).toBe('submitted');
        expect(calls).toEqual([['Country:US|CA', 'Region:Other|Ontario'], ['Region:California|Other']]);
        const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
        expect(body).toContain('a=US');
        expect(body).toContain('b=California');
        expect(body).toContain('ch=1'); // the extra round did not select Country again
      })();
    }, T);
  }

  /** Country has no blank option (US, its first, is the page's default), and each change of it resets Region to its first option after `delay` ms. */
  const DEP_NOBLANK = (delay: number) => ({
    '/dep3': {
      html: form('/done', NE + '<label for=a>Country<select id=a name=a required><option>US</option><option>CA</option></select></label><label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label><input type=hidden id=ch name=ch>') +
        `<script>let n=0;a.onchange=()=>{ch.value=++n;setTimeout(()=>{b.innerHTML='<option>Other</option><option>California</option>'},${delay})}</script>`,
    },
    '/done': { html: OK_PAGE },
  });

  it('a parent whose answer is the page default is not selected again: Region ends on the AI-picked option (no review)', async () => {
    const calls: string[][] = [];
    await withRunner(DEP_NOBLANK(300), { models: pickRegion(calls) }, async ({ f, h, runner }) => {
      await runner.run(f.url('/dep3'));
      expect(h.calls.at(-1)).toBe('submitted');
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('a=US');
      expect(body).toContain('b=California');
      expect(body).toContain('ch=1');
    })();
  }, T);

  it('the same under unsure: the option shown for approval is the option posted', async () => {
    const calls: string[][] = [];
    await withRunner(DEP_NOBLANK(300), { stop: 'unsure', models: pickRegion(calls) }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/dep3'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      runner.approve();
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(shown).toBe('California');
      expect(body).toContain(`b=${shown}`);
    })();
  }, T);

  /** Changing Country resets Region to its first option `delay` ms later, the options unchanged. */
  const RESET = (delay: number) => ({
    '/reset': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + SEL('b', 'Region', ['Other', 'Ontario'])) +
        `<script>a.onchange=()=>setTimeout(()=>{b.selectedIndex=0},${delay})</script>`,
    },
    '/done': { html: OK_PAGE },
  });
  const ontario = () => countryModels((label) => (label === 'Country' ? 'US' : 'Ontario'), []);

  it('a select the page reset after it was filled is filled again before the release', async () => {
    await withRunner(RESET(300), { models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/reset'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('a select reset while the review is shown: what is posted is what was approved', async () => {
    await withRunner(RESET(4000), { stop: 'unsure', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/reset'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      await runner.page?.waitForFunction(() => (document.querySelector('#b') as HTMLSelectElement).selectedIndex === 0);
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        if (runner.snapshot().review) runner.approve();
        await new Promise((r) => setTimeout(r, 50));
      }
      await done;
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(shown).toBe('Ontario');
      expect(body).toContain('b=Ontario');
    })();
  }, T);

  /** Changing Country (no blank option) puts Region's radios back on Other after `delay` ms. */
  const RADIOS_RESET = (delay: number) => ({
    '/rad': {
      html: form('/done', NE + '<label for=a>Country<select id=a name=a required><option>US</option><option>CA</option></select></label><fieldset><legend>Region</legend><label><input type=radio name=b value=Other required checked>Other</label><label><input type=radio name=b value=Ontario>Ontario</label></fieldset>') +
        `<script>a.onchange=()=>setTimeout(()=>{document.querySelector('[name=b][value=Other]').checked=true},${delay})</script>`,
    },
    '/done': { html: OK_PAGE },
  });

  it('a radio group the page reset after it was filled is filled again: Ontario is posted', async () => {
    await withRunner(RADIOS_RESET(300), { models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/rad'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('the same under unsure: the radio shown for approval is the radio posted', async () => {
    await withRunner(RADIOS_RESET(300), { stop: 'unsure', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/rad'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      runner.approve();
      await done;
      expect(shown).toBe('Ontario');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain(`b=${shown}`);
    })();
  }, T);

  it('a page that resets a select between the last check and the click is not sent as it is: the field is filled again and the approved option is posted', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    await withRunner({
      '/late': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/late'));
      expect(h.calls.at(-1)).toBe('submitted');
      const posted = f.log.filter((l) => l.method === 'POST');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toContain('b=Ontario');
    })();
  }, T);

  /** A Region field (blank first option, Other/Ontario/Quebec; or radios with no default) the AI answers Ontario; the page moves it to Quebec: in beforeRelease, or 300 ms after Country changes. */
  const QUEBEC = (kind: 'select' | 'radio', handler: boolean) => ({
    '/qc': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + (kind === 'select'
        ? '<label for=b>Region<select id=b name=b required><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>'
        : '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=radio name=b value=${o} required>${o}</label>`).join('') + '</fieldset>')) +
        (handler ? `<script>a.onchange=()=>setTimeout(()=>{${kind === 'select' ? "b.value='Quebec'" : "document.querySelector('[name=b][value=Quebec]').checked=true"}},300)</script>` : ''),
    },
    '/done': { html: OK_PAGE },
  });
  for (const kind of ['select', 'radio'] as const)
    for (const when of ['beforeRelease', 'handler'] as const)
      for (const stop of ['never', 'unsure'] as const) {
        it(`a ${kind} the page moves to another non-default option (${when}) is answered again, not read as typed: ${stop}`, async () => {
          let r: ApplyRunner | undefined;
          let flips = 0;
          const beforeRelease = async () => {
            if (when === 'beforeRelease' && flips++ === 0) await r?.page?.evaluate((k) => { if (k === 'select') (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; else (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; }, kind);
          };
          await withRunner(QUEBEC(kind, when === 'handler'), { stop, models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
            r = runner;
            const done = runner.run(f.url('/qc'));
            const seen: { value: string; source: string }[] = [];
            for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
              const rv = runner.snapshot().review;
              if (rv) {
                const x = rv.fields.find((y) => y.label === 'Region');
                if (x) seen.push({ value: x.value, source: x.source });
                runner.approve();
              }
              await new Promise((res) => setTimeout(res, 50));
            }
            await done;
            expect(h.calls.at(-1)).toBe('submitted');
            expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
            if (stop === 'unsure') {
              expect(seen.length).toBeGreaterThan(0);
              for (const x of seen) expect(x).toEqual({ value: 'Ontario', source: 'guess' });
            }
          })();
        }, T);
      }

  it('two resets before the click do not use up the release cap: the third pass posts', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ < 2) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
    };
    await withRunner(QUEBEC('select', false), { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toHaveLength(1);
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(3); // two passes stopped before the click, one sent
      expect(h.states.some((x) => x.turn === 'no-move')).toBe(false);
      // each stopped pass puts the run back to running before the next one commits (the state is not left as submitting)
      const cs = h.calls.map((c, i) => (c === 'commitSubmitting' ? i : -1)).filter((i) => i >= 0);
      for (const [i, at] of cs.slice(0, 2).entries()) expect(h.calls.slice(at, cs[i + 1])).toContain('state running');
    })();
  }, T);

  /** Region as checkboxes (Other, Ontario, Quebec; `def` ticked from the start). The page ticks Quebec itself: 300 ms after Country changes, or in beforeRelease. */
  const BOXES = (handler: boolean, def = '') => ({
    '/box': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}${o === def ? ' checked' : ''}>${o}</label>`).join('') + '</fieldset>') +
        (handler ? "<script>a.onchange=()=>setTimeout(()=>{document.querySelector('[name=b][value=Quebec]').checked=true},300)</script>" : ''),
    },
    '/done': { html: OK_PAGE },
  });
  for (const when of ['handler', 'beforeRelease'] as const)
    for (const stop of ['never', 'unsure'] as const) {
      it(`a checkbox the page ticks by itself (${when}) is never posted without approval: ${stop}`, async () => {
        let r: ApplyRunner | undefined;
        let flips = 0;
        const beforeRelease = async () => {
          if (when === 'beforeRelease' && flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; });
        };
        await withRunner(BOXES(when === 'handler'), { stop, models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
          r = runner;
          const done = runner.run(f.url('/box'));
          for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.turn !== 'stuck' && Date.now() - t < 60_000; ) {
            if (runner.snapshot().review) runner.approve();
            await new Promise((res) => setTimeout(res, 50));
          }
          await done;
          // The page's own tick is never absorbed: the run stops for the user and nothing is posted.
          expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
          expect(h.steps.map((x) => x.text)).toContain('The form keeps changing');
          expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
        })();
      }, T);
    }

  it('a box ticked by default before the fill is not drift: posted with the AI\'s box, in one pass', async () => {
    await withRunner(BOXES(false, 'Other'), { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/box'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=Other');
      expect(body).toContain('b=Ontario');
    })();
  }, T);

  it('a box the page ticks while the agent\'s own box is not ready is not absorbed on the retry', async () => {
    await withRunner({
      '/p2': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}>${o}</label>`).join('') + "</fieldset><script>a.onchange=()=>{const on=document.querySelector('[name=b][value=Ontario]');on.disabled=true;document.querySelector('[name=b][value=Quebec]').checked=true;setTimeout(()=>{on.disabled=false},1500)}</script>") },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/p2'));
      for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.s !== 'waiting' && Date.now() - t < 60_000; ) await new Promise((res) => setTimeout(res, 50));
      await done;
      expect(h.calls).not.toContain('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
    })();
  }, T);

  it('a checkbox group the page relabels and ticks another box in is not absorbed: the copied set keeps it drift', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { document.querySelector('legend')!.textContent = 'Region or state'; (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; });
    };
    await withRunner(BOXES(false), { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/box'));
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').not.toContain('b=Quebec');
    })();
  }, T);

  for (const stop of ['never', 'unsure'] as const)
    it(`an optional select the page relabels and moves is asked, never skipped, when the AI does not answer the new label: ${stop}`, async () => {
      let r: ApplyRunner | undefined;
      let flips = 0;
      const beforeRelease = async () => {
        if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
      };
      const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
      await withRunner({
        '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
        '/done': { html: OK_PAGE },
      }, { stop, models, beforeRelease }, async ({ f, h, runner }) => {
        r = runner;
        const done = runner.run(f.url('/qc'));
        for (const t = Date.now(); !h.calls.includes('submitted') && !runner.snapshot().questions.length && Date.now() - t < 60_000; ) {
          if (runner.snapshot().review) runner.approve();
          await new Promise((res) => setTimeout(res, 50));
        }
        const q = runner.snapshot().questions[0];
        // The relabelled field is never sent unasked: it is asked (with the page's value), or what was approved is what is posted.
        if (q) {
          expect(q.label).toContain('Region');
          expect(q.context).toBe('The page shows: Quebec');
          expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
          runner.answer({ fieldId: q.fieldId, value: 'Ontario' }, () => undefined);
        }
        for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
          if (runner.snapshot().review) runner.approve();
          await new Promise((res) => setTimeout(res, 50));
        }
        await done;
        expect(q).toBeDefined();
        expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
      })();
    }, T);

  it('an optional select the page relabels and resets to blank is skipped, not asked: nothing to send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = ''; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(runner.snapshot().questions).toEqual([]);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=');
    })();
  }, T);

  it('a box the page ticks during the AI call, in a group the AI leaves unanswered, is never posted unshown (always)', async () => {
    let r: ApplyRunner | undefined;
    let ticked = false;
    const models = countryModels((label) => (label === 'Country' ? 'US' : null), [], async () => {
      if (!ticked) { ticked = true; await r?.page?.evaluate(() => { (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; }); }
    });
    await withRunner(BOXES(false), { stop: 'always', models }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/box'));
      const shown: string[] = [];
      for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.turn !== 'stuck' && Date.now() - t < 60_000; ) {
        const rv = runner.snapshot().review;
        if (rv) { shown.push(...rv.fields.filter((x) => x.label === 'Region').map((x) => x.value)); runner.approve(); }
        await new Promise((res) => setTimeout(res, 50));
      }
      await done;
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      // Quebec is posted only if a review showed it; here it is never posted and the run stops for the user.
      if (body.includes('b=Quebec')) expect(shown.join()).toContain('Quebec');
      expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
      expect(body).toBe('');
    })();
  }, T);

  it('an optional select the page relabels and resets to its default option is asked, not skipped: the default is never posted unshown', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/dflt': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/dflt'));
      for (const t = Date.now(); !h.calls.includes('submitted') && !runner.snapshot().questions.length && Date.now() - t < 60_000; ) await new Promise((res) => setTimeout(res, 50));
      const q = runner.snapshot().questions[0];
      expect(q?.context).toBe('The page shows: Other');
      expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
      runner.answer({ fieldId: q.fieldId, value: 'Ontario' }, () => undefined);
      await done;
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('an optional select the page relabels and resets to its placeholder text is skipped, not asked: nothing to send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option value="">Choose one</option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(runner.snapshot().questions).toEqual([]);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=');
    })();
  }, T);

  it('the settle after a fill is spent on an AI-planned select or box, not on an AI text fill', async () => {
    const count = async (inner: string, answer: (label: string) => string | null) => {
      const spy = vi.spyOn(ApplyRunnerProto, 'settle');
      const base = fakeModels();
      const model = base.applyMap() as Exclude<LanguageModel, string>;
      type Call = { prompt: { content: unknown }[] };
      const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
      const models = { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
        const out = [...JSON.stringify(o.prompt).matchAll(/\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"(Nickname|Region)\\"/g)].map((m) => ({ id: m[1], label: m[2] }));
        return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: out.map((x) => ({ id: x.id, value: answer(x.label), basis: 'guess', essay: false })) }) }] };
      } }) } as unknown as Models;
      let n = 0;
      await withRunner({ '/s': { html: form('/done', NE + inner) }, '/done': { html: OK_PAGE } }, { stop: 'never', models }, async ({ f, h, runner }) => {
        await runner.run(f.url('/s'));
        expect(h.calls.at(-1)).toBe('submitted');
        n = spy.mock.calls.length;
      })();
      spy.mockRestore();
      return n;
    };
    const nick = '<label for=n>Nickname</label><input id=n name=n>';
    const region = '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option></select></label>';
    const textUnanswered = await count(nick, () => null);
    const textAnswered = await count(nick, () => 'Ada');
    const selectAnswered = await count(region, () => 'Ontario');
    const selectUnanswered = await count(region, () => null);
    expect(textAnswered).toBe(textUnanswered);
    expect(selectAnswered).toBe(selectUnanswered + 1);
  }, T);

  it('a page that unticks a default box when another is ticked (an exclusive "None") is not drift', async () => {
    await withRunner({
      '/excl': {
        html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}${o === 'Other' ? ' checked' : ''}>${o}</label>`).join('') + "</fieldset><script>document.querySelectorAll('[name=b]').forEach((e)=>e.onchange=()=>{if(e.value!=='Other')document.querySelector('[name=b][value=Other]').checked=false})</script>"),
      },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/excl'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=Ontario');
      expect(body).not.toContain('b=Other');
    })();
  }, T);

  it('a field the page relabels and moves to another option between the last check and the click is answered again, never read as typed', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
    };
    await withRunner(QUEBEC('select', false), { stop: 'unsure', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/qc'));
      const seen: { value: string; source: string }[] = [];
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        const x = runner.snapshot().review?.fields.find((y) => y.label.startsWith('Region'));
        if (x) { seen.push({ value: x.value, source: x.source }); runner.approve(); }
        await new Promise((res) => setTimeout(res, 50));
      }
      await done;
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
      for (const x of seen) expect(x.source).not.toBe('typed');
    })();
  }, T);

  it('a field that appears between the last check and the click is planned before the send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#nick') as HTMLElement).hidden = false; });
    };
    await withRunner({
      '/appear': { html: form('/done', NE + '<label for=nick id=nl hidden>Nickname</label><input id=nick name=nick hidden>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/appear'));
      expect(h.steps.map((x) => x.text)).toContain('The page changed just before the send');
      expect(h.calls.at(-1)).toBe('submitted');
    })();
  }, T);

  it('a list swapped between the last check and the click: the answer made for the old list is not sent', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).innerHTML = '<option>Other</option><option>California</option>'; });
    };
    const calls: string[][] = [];
    await withRunner({
      '/late2': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: pickRegion(calls), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/late2'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toHaveLength(1);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=California');
    })();
  }, T);

  it('a list swapped while the review is shown: approving makes the AI pick again, and the new option is posted', async () => {
    const calls: string[][] = [];
    await withRunner(DEP(4000), { stop: 'unsure', models: pickRegion(calls) }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/dep2'));
      await h.until('review');
      await runner.page?.waitForFunction(() => [...document.querySelectorAll('#b option')].some((o) => o.textContent === 'California'));
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        if (runner.snapshot().review) runner.approve();
        await new Promise((r) => setTimeout(r, 50));
      }
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      expect(calls.length).toBe(2);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=California');
      expect(body).toContain('ch=1');
    })();
  }, T);

  it('a list that changes on every read stops the run at the round cap, never loops', async () => {
    const calls: string[][] = [];
    const models = countryModels(() => 'Other', calls);
    await withRunner({
      '/churn': {
        html: form('/done', NE + `<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>x0</option></select></label>`) +
          "<script>let n=0;setInterval(()=>{b.innerHTML='<option></option><option>Other</option><option>x'+(++n)+'</option>'},50)</script>",
      },
      '/done': { html: OK_PAGE },
    }, { models }, async ({ f, h, runner }) => {
      await runner.run(f.url('/churn'));
      expect(calls.length).toBe(6);
      expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
      expect(h.calls).not.toContain('submitted');
    })();
  }, T);

  it('always: a forward control that changed while it waited for the OK goes back for a new review, never a stale click', withRunner({
    '/swap': { html: form('/done', NE, 'Next') + "<script>setTimeout(()=>{const b=document.querySelector('button');b.outerHTML='<button type=submit>Submit application</button>'},3000)</script>" },
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/swap'));
    await h.until('review');
    expect(runner.snapshot().review?.final).toBe(false);
    await new Promise((r) => setTimeout(r, 3500));
    runner.approve();
    for (const t = Date.now(); h.states.filter((x) => x.s === 'review').length < 2 && Date.now() - t < 20_000; ) await new Promise((r) => setTimeout(r, 25));
    expect(h.state?.s).toBe('review');
    expect(runner.snapshot().review?.final).toBe(true);
    expect(h.steps.map((x) => x.text)).toContain('The page changed while it waited for your OK');
    expect(posts(f)).toEqual([]);
    runner.approve();
    await done;
    expect(posts(f)).toEqual(['POST /done']);
  }), T);

  it('Stop during a goto that never answers returns at once', withRunner({ '/hang': { hang: true } }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/hang'));
    await new Promise((r) => setTimeout(r, 500));
    const t = Date.now();
    runner.stop();
    await done;
    expect(Date.now() - t).toBeLessThan(500);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
  }), T);

  it('settle: a post that never stops navigating is bounded (at most 4 settles of 15 s each) and stops as no-apply', withRunner({
    '/hop': { html: "<p>Hop</p><script>setTimeout(()=>location.replace('/hop?'+Date.now()),300)</script>" },
  }, {}, async ({ f, h, runner }) => {
    // Design worst case: the load settle, the one re-settle before no-apply, and one retry settle for each of the two reads that
    // threw mid-navigation. Count them (the number does not depend on machine load, unlike elapsed time); past the cap, Stop the run.
    const MAX_SETTLES = 4;
    const took: number[] = [];
    // Calls, not finished settles: a settle past the cap is Stopped and never finishes, but still counts.
    let calls = 0;
    const r = runner as unknown as { settle: () => Promise<void> };
    const settle = r.settle.bind(runner);
    r.settle = async () => {
      if (++calls > MAX_SETTLES) return void runner.stop();
      const t = Date.now();
      try { await settle(); } finally { took.push(Date.now() - t); }
    };
    await runner.run(f.url('/hop'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(took.length).toBeGreaterThanOrEqual(2);
    expect(calls).toBeLessThanOrEqual(MAX_SETTLES);
    for (const ms of took) expect(ms).toBeLessThan(15_000 + 2000); // each settle ends at its own 15 s cap
  }), 120_000);

  it('Stop during settle returns at once', withRunner({
    '/hop': { html: "<p>Hop</p><script>setTimeout(()=>location.replace('/hop?'+Date.now()),300)</script>" },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/hop'));
    await new Promise((r) => setTimeout(r, 1500));
    const t = Date.now();
    runner.stop();
    await done;
    expect(Date.now() - t).toBeLessThan(500);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
  }), T);

  it('Stop while settle waits for a load that never comes returns at once', withRunner({
    '/post': { html: '<a href=/slow>Apply now</a>' },
    '/slow': { html: '<img src=/hang>' + form('/done') },
    '/hang': { hang: true },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/post'));
    for (const t = Date.now(); !h.steps.some((x) => x.text === 'Clicked Apply now') && Date.now() - t < 10_000; ) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 1000));
    const t = Date.now();
    runner.stop();
    await done;
    expect(Date.now() - t).toBeLessThan(500);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
  }), T);

  it('a form that grows a field on every fill is the user\'s turn after 5 rounds, nothing sent', withRunner({
    '/grow': {
      html: `<form method=post action=/done id=g>${NE}<button>Submit</button></form><script>let n=0;fn.oninput=()=>{n++;const l=document.createElement('label');l.htmlFor='z'+n;l.textContent='Extra '+n;const i=document.createElement('input');i.id=i.name='z'+n;g.prepend(l,i)}</script>`,
    },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/grow'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'stuck' });
    expect(h.steps.map((x) => x.text)).toContain('The form keeps changing');
    expect(posts(f)).toEqual([]);
  }), T);

  it('round 2: a planned field hidden while a question waits goes back to the read; no crash, the run goes on', withRunner({
    '/hide': { html: form('/done', '<label for=r>Resume</label><input type=file id=r name=r>' + NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/hide'));
    await h.until('waiting');
    await runner.page?.evaluate(() => {
      const em = document.getElementById('em') as HTMLInputElement;
      em.hidden = true;
      (em.labels?.[0] as HTMLElement).hidden = true;
    });
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Letter.' }, () => undefined);
    await done;
    expect(h.steps.map((x) => x.text)).toContain('The page changed while the agent waited');
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('r=resume.pdf&fn=Ada+Lovelace&em=&c=Letter.');
  }), T);

  it('round 2: the user navigates while a question waits: back to the read on the new page', withRunner({
    '/a': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
    '/b': { html: form('/done', NE + PHONE, 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/a'));
    await h.until('waiting');
    await runner.page?.goto(f.url('/b'));
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Letter.' }, () => undefined);
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+Lovelace&em=ada%40x.io&ph=5550100');
  }), T);

  it('round 2: typed values equal to the profile and a one-letter answer still count as carried: submitted', withRunner({
    '/single': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/single'));
    await h.until('waiting');
    await runner.page?.fill('#fn', 'Ada Lovelace');
    await runner.page?.fill('#em', 'ada@x.io');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'L' }, () => undefined);
    await done;
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+Lovelace&em=ada%40x.io&c=L');
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  for (const button of ['Submit application', 'Apply now'])
    it(`round 3: a field hidden on the identified form (button "${button}") keeps it the form: no Apply step, submitted`, withRunner({
      '/hide': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', button) },
      '/done': { html: OK_PAGE },
    }, {}, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/hide'));
      await h.until('waiting');
      await runner.page?.evaluate(() => {
        const em = document.getElementById('em') as HTMLInputElement;
        em.hidden = true;
        (em.labels?.[0] as HTMLElement).hidden = true;
      });
      runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Letter.' }, () => undefined);
      await done;
      const texts = h.steps.map((x) => x.text);
      expect(texts).toContain('The page changed while the agent waited');
      // An Apply-branch click is an `ok` step; the release's click of the form's own button is a `now` step.
      expect(h.steps.filter((x) => (x.kind === 'ok' && x.text.startsWith('Clicked')) || x.text === 'Looked for an Apply button')).toEqual([]);
      expect(h.steps.filter((x) => x.kind === 'now' && x.text.startsWith('Clicked')).map((x) => x.text)).toEqual([`Clicked ${button}`]);
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+Lovelace&em=&c=Letter.');
    }), T);
});

/** An applyMap model that guesses for every field it is asked about (the catalog's "unsure" value). */
/** fakeModels whose essay model records each prompt's text and fails its first `failFirst` calls (the essay is then asked). */
function essayCapture(prompts: string[], failFirst = 0): Models {
  let calls = 0;
  const base = fakeModels();
  const model = base.applyEssay() as Exclude<LanguageModel, string>;
  type Call = { prompt: { content: unknown }[] };
  const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
  return {
    ...base,
    applyEssay: () => ({
      ...model,
      doGenerate: async (o: Call) => {
        prompts.push(o.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n'));
        if (++calls <= failFirst) throw new Error('draft failed');
        return gen(o);
      },
    }) as unknown as LanguageModel,
  };
}

function guessing(prompts: string[] = []): Models {
  const base = fakeModels();
  const model = base.applyMap() as Exclude<LanguageModel, string>;
  type Call = { prompt: { content: unknown }[] };
  const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
  return {
    ...base,
    applyMap: () => ({
      ...model,
      doGenerate: async (o: Call) => {
        const text = o.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
        prompts.push(text);
        const fields = [...text.matchAll(/"id":"([^"]+)"/g)].map(([, id]) => ({ id, value: 'Ada the Engine', basis: 'guess', essay: false }));
        return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields }) }] };
      },
    }),
  } as unknown as Models;
}

describe('review scope (applyReviewAt)', () => {
  const NICK = '<label for=n>Nickname</label><input id=n name=n>';
  /** Page 1 holds a guess (Nickname); pages 2 and 3 only profile values; page 3's control looks final. */
  const THREE = {
    '/s/1': { html: form('/s/2', ind(1, 3) + NE + NICK, 'Next') },
    '/s/2': { html: form('/s/3', ind(2, 3) + PHONE, 'Continue') },
    '/s/3': { html: form('/done', ind(3, 3) + RADIOS, 'Submit application') },
    '/done': { html: OK_PAGE },
  };
  const reviews = (h: { states: { s: string }[] }) => h.states.filter((x) => x.s === 'review').length;

  for (const reviewAt of ['page', 'bogus'] as const)
    it(`${reviewAt}: unsure with a guess on page 1 stops on page 1 (an unknown stored scope is page)`, withRunner(THREE, { stop: 'unsure', reviewAt: reviewAt as 'page', models: guessing() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/s/1'));
      await h.until('review');
      expect(runner.snapshot().review).toMatchObject({ page: 1, final: false, reason: 'answered', guessed: 1, sentBefore: [] });
      expect(runner.snapshot().review?.fields.map((x) => x.label)).toEqual(['Full name', 'Email', 'Nickname']);
      expect(posts(f)).toEqual([]);
      runner.approve();
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      expect(reviews(h)).toBe(1);
    }), T);

  it('page + always: every page is reviewed with only its own fields, nothing in sentBefore', withRunner(THREE, { stop: 'always' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/s/1'));
    for (const n of [1, 2, 3]) {
      for (const t = Date.now(); !(h.state?.s === 'review' && runner.snapshot().review?.page === n) && Date.now() - t < 20_000; ) await new Promise((r) => setTimeout(r, 25));
      expect(runner.snapshot().review).toMatchObject({ page: n, final: n === 3, reason: 'always', sentBefore: [] });
      expect(runner.snapshot().review?.fields.every((x) => x.page === n)).toBe(true);
      expect(posts(f)).toHaveLength(n - 1);
      runner.approve();
    }
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(reviews(h)).toBe(3);
  }), T);

  it('end: the same stops only on page 3, with pages 1 and 2 in sentBefore', withRunner(THREE, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/s/1'));
    await h.until('review');
    const review = runner.snapshot().review;
    expect(review).toMatchObject({ page: 3, final: true, reason: 'answered', guessed: 0 });
    expect(review?.fields.map((x) => [x.page, x.label])).toEqual([[3, 'Are you authorized to work in the US?']]);
    expect(review?.sentBefore).toEqual([
      { page: 1, label: 'Full name', value: 'Ada Lovelace', source: 'profile' },
      { page: 1, label: 'Email', value: 'ada@x.io', source: 'profile' },
      { page: 1, label: 'Nickname', value: 'Ada the Engine', source: 'guess' },
      { page: 2, label: 'Phone', value: '5550100', source: 'profile' },
    ]);
    expect(posts(f)).toEqual(['POST /s/2', 'POST /s/3']);
    expect(reviews(h)).toBe(1);
    runner.approve();
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /s/2', 'POST /s/3', 'POST /done']);
  }), T);

  it('end: a final page that changed while it waited for the OK is reviewed again for the carried reason', withRunner({
    ...THREE,
    '/s/3': { html: form('/done', ind(3, 3) + RADIOS, 'Submit application') + "<script>setTimeout(()=>{document.querySelector('button').outerHTML='<button type=submit>Send application</button>'},3000)</script>" },
  }, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/s/1'));
    await h.until('review');
    await new Promise((r) => setTimeout(r, 3500));
    runner.approve();
    for (const t = Date.now(); reviews(h) < 2 && Date.now() - t < 20_000; ) await new Promise((r) => setTimeout(r, 25));
    expect(h.steps.map((x) => x.text)).toContain('The page changed while it waited for your OK');
    expect(h.state?.s).toBe('review');
    expect(runner.snapshot().review).toMatchObject({ page: 3, reason: 'answered' });
    expect(posts(f)).toEqual(['POST /s/2', 'POST /s/3']);
    runner.approve();
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  // The probe's adversarial controls (review round 1): each is the page that looks final, reviewed for the carried guess.
  for (const [name, b] of [
    ['Submit and continue', '<button type=submit>Submit and continue</button>'],
    ['Continue to submit', '<button type=submit>Continue to submit</button>'],
    ['Review application', '<button type=submit>Review application</button>'],
    ['Next: submit', '<button type=submit>Next: submit</button>'],
    ['Submit for review', '<button type=submit>Submit for review</button>'],
    ['a blank input type=submit', '<input type=submit>'],
    ['an aria-label-only Submit', '<button type=submit aria-label="Submit"><svg width=16 height=16><rect width=16 height=16 /></svg></button>'],
    ['Envoyer', '<button type=submit>Envoyer</button>'],
    ['an input "Submit application" labelled "Continue"', '<input type=submit value="Submit application" aria-label="Continue">'],
    ['a "Next" labelled by "Submit application"', '<span id=lb>Submit application</span><button type=submit aria-labelledby=lb>Next</button>'],
    ['a "Next" titled "Send application"', '<button type=submit title="Send application">Next</button>'],
  ])
    it(`end: page 2 with ${name} is reviewed for the carried guess, page 1 in sentBefore`, withRunner({
      '/s/1': { html: form('/s/2', ind(1, 2) + NE + NICK, 'Next') },
      '/s/2': { html: `<form method=post action=/done>${ind(2, 2)}${PHONE}${b}</form>` },
      '/done': { html: OK_PAGE },
    }, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/s/1'));
      await h.until('review');
      expect(runner.snapshot().review).toMatchObject({ page: 2, reason: 'answered' });
      expect(runner.snapshot().review?.sentBefore.map((x) => x.label)).toEqual(['Full name', 'Email', 'Nickname']);
      expect(posts(f)).toEqual(['POST /s/2']);
      runner.approve();
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      expect(reviews(h)).toBe(1);
    }), T);

  for (const next of ['Next', 'Continue', 'Save and continue', 'Proceed'])
    it(`end: a page-2 "${next}" is released unreviewed; only the final page is reviewed`, withRunner({
      ...THREE,
      '/s/2': { html: form('/s/3', ind(2, 3) + PHONE, next) },
    }, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/s/1'));
      await h.until('review');
      expect(runner.snapshot().review).toMatchObject({ page: 3, reason: 'answered' });
      expect(posts(f)).toEqual(['POST /s/2', 'POST /s/3']);
      runner.approve();
      await done;
      expect(reviews(h)).toBe(1);
    }), T);

  it('end + always: stops only on the final page', withRunner(THREE, { stop: 'always', reviewAt: 'end' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/s/1'));
    await h.until('review');
    expect(runner.snapshot().review).toMatchObject({ page: 3, final: true, reason: 'always' });
    expect(runner.snapshot().review?.sentBefore.map((x) => x.page)).toEqual([1, 1, 2]);
    expect(posts(f)).toEqual(['POST /s/2', 'POST /s/3']);
    runner.approve();
    await done;
    expect(h.calls.at(-1)).toBe('submitted');
    expect(reviews(h)).toBe(1);
  }), T);

  it('end: a page-1 "Next" that submits ends submitted, with no review', withRunner({
    '/n/1': { html: form('/done', NE + NICK, 'Next') },
    '/done': { html: OK_PAGE },
  }, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
    await runner.run(f.url('/n/1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /done']);
    expect(reviews(h)).toBe(0);
  }), T);

  it('end: a page-1 "Next" that sends with no confirmation ends confirm, with no review', withRunner({
    '/n/1': { html: form('/noconf', NE + NICK, 'Next') },
    '/noconf': { html: '<p>Done.</p>' },
  }, { stop: 'unsure', reviewAt: 'end', models: guessing() }, async ({ f, h, runner }) => {
    await runner.run(f.url('/n/1'));
    expect(h.state).toEqual({ s: 'confirm' });
    expect(posts(f)).toEqual(['POST /noconf']);
    expect(reviews(h)).toBe(0);
  }), T);
});

describe('secret answers (review round 2)', () => {
  const SSN = '<label for=ss>Social Security Number</label><input id=ss name=ssn required>';
  for (const reviewAt of ['page', 'end'] as const)
    it(`${reviewAt}: an answered SSN is sent, shown as (hidden), never recorded or remembered`, withRunner({
      '/s/1': { html: form('/s/2', ind(1, 2) + NE + SSN, 'Next') },
      '/s/2': { html: form('/done', ind(2, 2) + PHONE, 'Submit application') },
      '/done': { html: OK_PAGE },
    }, { stop: 'unsure', reviewAt }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/s/1'));
      await h.until('waiting');
      const [q] = runner.snapshot().questions;
      expect(q).toMatchObject({ label: 'Social Security Number', reason: 'required' });
      const remembered: unknown[] = [];
      runner.answer({ fieldId: q.fieldId, value: '078-05-1120', remember: true }, (...a) => remembered.push(a));
      expect(remembered).toEqual([]);
      await h.until('review');
      const review = runner.snapshot().review;
      const shown = [...(review?.fields ?? []), ...(review?.sentBefore ?? [])];
      expect(shown.find((x) => x.label === 'Social Security Number')).toEqual({ page: 1, label: 'Social Security Number', value: '(hidden)', source: 'asked' });
      expect(review?.page).toBe(reviewAt === 'end' ? 2 : 1);
      runner.approve();
      await done;
      expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.url === '/s/2')?.body).toContain('ssn=078-05-1120');
      expect(JSON.stringify(h.records)).not.toContain('078-05-1120');
      expect(JSON.stringify(runner.snapshot())).not.toContain('078-05-1120');
    }), T);
});

describe('control names that disagree (review round 3)', () => {
  for (const [b, shown] of [
    ['<span id=lb>Submit application</span><button type=submit aria-labelledby=lb>Next</button>', 'Submit application'],
    ['<input type=submit value="Submit application" aria-label="Continue">', 'Submit application'],
    ['<button type=submit title="Send application">Continue</button>', 'Send application'],
  ] as const)
    it(`the step and review.final read the final name of ${b}`, withRunner({
      '/s': { html: `<form method=post action=/done>${NE}${b}</form>` },
      '/done': { html: OK_PAGE },
    }, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/s'));
      await h.until('review');
      expect(runner.snapshot().review?.final).toBe(true);
      expect(h.steps.map((x) => x.text)).toContain(`Waiting for your OK before ${shown}`);
    }), T);
});

describe('a saved secret answer (review round 3)', () => {
  const saved = [
    { id: 1, key: 'social security number', question: 'Social Security Number', answer: '078-05-1120', uses: 0, lastUsedOn: null, secret: true },
    { id: 2, key: 'favourite colour', question: 'Favourite colour', answer: 'Teal', uses: 0, lastUsedOn: null, secret: false },
  ];
  const seen: string[] = [];
  it('fills the SSN, is never in the AI prompt, and the record shows (hidden)', withRunner({
    '/s': { html: form('/done', NE + '<label for=ss>Social Security Number</label><input id=ss name=ssn required><label for=n>Nickname</label><input id=n name=n>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, { saved, models: guessing(seen) }, async ({ f, h, runner }) => {
    await runner.run(f.url('/s'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('ssn=078-05-1120');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('Teal');
    expect(seen[0]).not.toMatch(/078-05-1120|Social Security/);
    expect(h.records.at(-1)?.fields?.find((x) => x.label === 'Social Security Number')).toEqual({ page: 1, label: 'Social Security Number', value: '(hidden)', source: 'saved', savedId: 1 });
    expect(JSON.stringify(h.records)).not.toContain('078-05-1120');
  }), T);
});
