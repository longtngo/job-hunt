// readPage on Lever's question cards (real markup from saved pages): each question reads with its own text, a resume with a
// star in its title reads required, Pronouns is one checkbox field, and the extra file input is a field.
import { describe, expect, it } from 'vitest';
import { type Field, readPage } from './extract';
import { cold, form, NE, OK_PAGE, on } from './test/forms';
import { answering, withRunner } from '../apply/test/host';
import { resolveRules, type ResolveCtx } from './resolve';
import { ASHBY_CSS, ASHBY_LIVE as A } from './test/ashby-live';
import { LEVER_CSS, LEVER_LIVE as L } from './test/lever-live';

const BASIS = 'cards[ce1d180e-c50b-4e54-9495-864936482662]';
const ALEDADE = 'cards[96aa0785-5450-4c7d-ad23-b954289c8404]';
const lever = (inner: string) => `<form id=application-form method=post>${inner}<button type=submit>Submit</button></form>`;
const page = (...cards: string[]) => `${LEVER_CSS}${lever(`<ul>${cards.join('')}</ul>`)}`;
const BASIS_PAGE = page(L.location, L.resume, L.fullName, L.pronouns, L.hear, L.linkedinText, L.sponsorRadio, L.essay, L.videoSelect, L.extraFile);
type Row = [string, string, string | null, boolean, number];
const rows = async (html: string): Promise<Row[]> => {
  let out: Row[] = [];
  await on(html, async (p) => {
    out = (await readPage(p, cold)).fields.map((f) => [f.kind, f.label, f.name, f.required, f.options.length]);
  });
  return out;
};
const T = 60_000;
const SPONSOR = 'Will you now or in the future require Sponsorship for employment visa status? ✱';
const HEAR = 'How did you hear about Basis? ✱';

const CONSENT = 'By clicking "Submit Application" I agree to the Aledade Applicant Privacy Policy & Terms of Service - https://www.aledade.com/privacy-policy-applicants ✱';
const LINKEDIN = 'Please share a link to your LinkedIn profile (for identity verification purposes). ✱';
const VIDEO = 'By submitting this application, you consent to your video interviews being recorded to help prevent candidate fraud and ensure a fair & secure hiring process. ✱';
const EXTRA = "If you have any additional files you'd like attached to your application, please upload them here.";

describe('readPage: Lever question cards', () => {
  // [row, page, the one row the field of this name must read as]
  const CASES: [string, string, Row][] = [
    ['R1 radio group', BASIS_PAGE, ['radio', SPONSOR, `${BASIS}[field4]`, true, 2]],
    ['R2 text field', BASIS_PAGE, ['text', HEAR, `${BASIS}[field0]`, true, 0]],
    ['R3 textarea', BASIS_PAGE, ['textarea', LINKEDIN, `${BASIS}[field3]`, true, 0]],
    ['R4 custom select', BASIS_PAGE, ['select', VIDEO, `${BASIS}[field8]`, true, 2]],
    ['R4 location select', BASIS_PAGE, ['select', 'Which location are you applying for?', 'opportunityLocationId', false, 3]],
    ['R5 lone consent checkbox', page(L.consentBox), ['checkbox', CONSENT, `${ALEDADE}[field8]`, true, 1]],
    ['R6 resume is required', BASIS_PAGE, ['file', 'Resume/CV ✱', 'resume', true, 0]],
    ['R7 Pronouns is one field', BASIS_PAGE, ['checkbox', 'Pronouns', 'pronouns', false, 11]],
    ['R8 the extra file input is a field', BASIS_PAGE, ['file', EXTRA, `${BASIS}[field9]`, false, 0]],
  ];
  it.each(CASES)('%s', async (_n, html, want) => {
    const r = await rows(html);
    expect(r.filter((x) => x[2] === want[2] && x[0] === want[0])).toEqual([want]);
  }, T);
});

// What main read before the change, recorded by running these arms on main: a card without the class, or outside Lever, is not touched.
describe('readPage: Lever rules touch only .application-question', () => {
  const plain = (html: string) => html.replace(/application-question/g, 'aq');
  it('C1: Full name, Gender and Race read as before', async () => {
    expect(await rows(page(L.fullName, L.gender, L.race))).toEqual([
      ['text', 'Full name ✱', 'name', true, 0],
      ['select', 'Gender', 'eeo[gender]', false, 4],
      ['select', 'Race', 'eeo[race]', false, 9],
    ]);
  }, T);
  it('C2: the same cards without the class read as main (placeholder, no label)', async () => {
    expect(await rows(plain(page(L.hear, L.sponsorRadio)))).toEqual([
      ['text', 'Type your response', `${BASIS}[field0]`, true, 0],
      ['radio', '', `${BASIS}[field4]`, true, 2],
    ]);
  }, T);
  it('C3: the extra file input without the class stays unread', async () => {
    expect(await rows(plain(page(L.extraFile)))).toEqual([]);
  }, T);
  it('C4: a named and a nameless checkbox outside Lever stay two fields', async () => {
    expect(await rows(form('<label><input type=checkbox name=a value=1> One</label><label><input type=checkbox value=2> Two</label>'))).toEqual([
      ['checkbox', 'One', 'a', false, 1],
      ['checkbox', 'Two', null, false, 1],
    ]);
  }, T);
});


describe('readPage: the Lever rules and their limits', () => {
  const q = (inner: string) => `<li class="application-question"><div class="application-label">Title</div><div class="application-field">${inner}</div></li>`;
  it('I3: only the first field of a question takes its title', async () => {
    expect(await rows(page(q('<input name=a placeholder=P1><input name=b placeholder=P2>')))).toEqual([
      ['text', 'Title', 'a', false, 0],
      ['text', 'P2', 'b', false, 0],
    ]);
  }, T);
  it('a question with an empty title keeps the label main reads', async () => {
    expect(await rows(page('<li class="application-question"><div class="application-label"></div><input name=a placeholder=P1></li>'))).toEqual([['text', 'P1', 'a', false, 0]]);
  }, T);
  it('a file input under a hidden parent stays unread', async () => {
    expect(await rows(page('<li class="application-question"><div class="application-label">Extra</div><a style="display:none"><input type=file name=f></a></li>'))).toEqual([]);
  }, T);
  it('I2: an Ashby question inside a .application-question keeps Ashby\'s reading', async () => {
    const wrap = (card: string) => `<div class="application-question"><div class="application-label">WRONG</div>${card}</div>`;
    const html = `${ASHBY_CSS}${lever(wrap(A.checkboxHear) + wrap(A.radio))}`;
    const r = await rows(html);
    expect(r.map((x) => [x[0], x[1], x[3], x[4]])).toEqual([
      ['checkbox', 'How did you hear about this job?', true, 10],
      ['radio', 'What is your current notice period (if applicable)?', true, 5],
    ]);
  }, T);
});

describe('readPage: Ashby checkboxes outside a fieldset', () => {
  it('I2: inside a .application-question they still group by name', async () => {
    const html = lever('<div class="application-question"><div data-field-path=x><label><input type=checkbox name=a>Alice</label><label><input type=checkbox name=b>Bob</label></div></div>');
    expect((await rows(html)).map((x) => [x[0], x[2], x[4]])).toEqual([['checkbox', 'a', 1], ['checkbox', 'b', 1]]);
  }, T);
});

describe('readPage: Lever Custom pronouns, scope and radios', () => {
  const T2 = T;
  const shown = (html: string) => html.replace('style="display:none;"', '');
  it('with Custom hidden, the Basis page has exactly its ten fields (no text field named pronouns)', async () => {
    const r = await rows(BASIS_PAGE);
    expect(r.map((x) => [x[0], x[2]])).toEqual([
      ['select', 'opportunityLocationId'], ['file', 'resume'], ['text', 'name'], ['checkbox', 'pronouns'],
      ['text', `${BASIS}[field0]`], ['textarea', `${BASIS}[field3]`], ['radio', `${BASIS}[field4]`], ['textarea', `${BASIS}[field6]`],
      ['select', `${BASIS}[field8]`], ['file', `${BASIS}[field9]`],
    ]);
  }, T2);
  it('the revealed Custom text box is voluntary and is asked, never sent to the AI', async () => {
    let fields: Field[] = [];
    await on(page(shown(L.pronouns)), async (p) => { fields = (await readPage(p, cold)).fields; });
    const custom = fields.filter((f) => f.kind === 'text');
    expect(custom.map((f) => f.label)).toEqual(['Custom']);
    expect(custom[0].attrs).toContain('Pronouns');
    const ctx: ResolveCtx = { details: {}, resumeName: null, saved: [], answers: {} };
    expect(resolveRules(custom as never, ctx).plans).toMatchObject([{ action: 'ask', ask: { reason: 'voluntary' } }]);
  }, T2);
  it('a form#application-form holding a non-Lever .application-question (no .application-label) reads as main', async () => {
    const html = '<form id=application-form method=post><div class="application-question"><label>Your name <input name=n></label></div><div class="application-question"><label>City <input name=c></label></div><button type=submit>Submit</button></form>';
    expect((await rows(html)).map((x) => [x[1], x[2]])).toEqual([['Your name', 'n'], ['City', 'c']]);
  }, T2);
  it('checkboxes in an .application-question div of a form without #application-form read as main', async () => {
    const box = '<div class="application-question"><label><input type=checkbox name=news value=1> Newsletter</label><label><input type=checkbox name=terms value=1> I accept the terms</label></div>';
    expect((await rows(form(box))).map((x) => [x[1], x[2]])).toEqual([['Newsletter', 'news'], ['I accept the terms', 'terms']]);
  }, T2);
});

describe('Lever radios', () => {
  it('radios of one question are grouped by name, not by question', async () => {
    const q = '<li class="application-question"><div class="application-label">Title</div><label><input type=radio name=a value=1>One</label><label><input type=radio name=b value=1>Two</label></li>';
    expect((await rows(page(q))).map((x) => [x[0], x[2], x[4]])).toEqual([['radio', 'a', 1], ['radio', 'b', 1]]);
  }, T);
});

describe('the runner on a Lever consent card', () => {
  it('ticks the consent box and review shows it with the question text', withRunner({
    '/p': { html: `${LEVER_CSS}<form id=application-form method=post action=/done>${NE}<ul>${L.consentBox}</ul><button type=submit>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    const asked = await answering(h, runner, 'review');
    expect(asked).toEqual([CONSENT]);
    expect(await runner.page?.evaluate(() => document.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked)).toBe(true);
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: CONSENT.replace(/ ✱$/, ''), value: 'Submit Application', source: 'asked' });
  }), 90_000);
});
