// @vitest-environment jsdom
// The cheap form check over the fill pages' shapes. jsdom has no checkVisibility: the stand-in below knows display,
// visibility and `hidden`, which is what the check asks Chrome for.
import { ASHBY_CSS, ASHBY_LIVE, LEVER_CSS, LEVER_LIVE } from '../../test/fixtures/forms/api-fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasForm, watchForm } from './form-check';

Element.prototype.checkVisibility = function (this: Element) {
  const s = getComputedStyle(this);
  if (s.display === 'none' || s.visibility === 'hidden' || this.hasAttribute('hidden')) return false;
  return this.parentElement?.checkVisibility() ?? true;
};

/** On a page titled as an application unless a row says otherwise. */
const count = (html: string, title = 'Apply') => {
  document.title = title;
  history.replaceState(null, '', '/x');
  document.body.innerHTML = html;
  return hasForm(document);
};
const input = (name: string, extra = '', type = 'text') => `<label>${name}<input type="${type}" ${extra}></label>`;
const form = (inner: string, attrs = '') => `<form ${attrs}>${inner}</form>`;
const EMAIL = input('Email', 'name="email"', 'email');
const NAME = input('Full name', 'name="name"');

describe('pages that are not an application give 0', () => {
  it.each([
    ['a search box', form(input('Search jobs', 'name="q"', 'search') + '<button>Search</button>')],
    ['a search box asking about resumes', form(input('Search resumes', 'name="q"'))],
    ['a login', form(EMAIL + input('Password', 'name="password"', 'password') + '<button>Sign in</button>')],
    ['an account form with a resume', form(EMAIL + input('Resume', 'name="resume"', 'file') + input('Password', '', 'password'))],
    ['a newsletter', form(NAME + EMAIL + '<button>Subscribe</button>')],
    ['a lone email with Apply', form(EMAIL + '<button>Apply</button>')],
    ['a contact form', form(NAME + EMAIL + '<label>Message<textarea name="message"></textarea></label><button>Send</button>')],
    ['a checkout', form(NAME + EMAIL + input('Address', 'name="address"') + input('Card number', 'name="cardnumber"') + '<button>Pay</button>')],
    ['a checkout known by autocomplete', form(NAME + EMAIL + input('LinkedIn', 'name="x"') + input('Number', 'autocomplete="cc-number"'))],
    ['a checkout with a coupon Apply', form(input('CVV', 'name="c"') + EMAIL + input('Coupon', 'name="coupon"') + '<button>Apply</button>')],
    ['filters with an Apply filters button', form(EMAIL + input('City', 'name="city"') + '<button>Apply filters</button>')],
    ['fields outside any form under an Apply button', EMAIL + NAME + '<button>Apply</button>'],
    ['an upload of a picture', form(EMAIL + input('Photo', 'accept="image/*" name="photo"', 'file'))],
    ['nothing', '<p>Hello</p>'],
    ['two names and an Apply button, no email', form(NAME + input('City', 'name="city"') + '<button>Apply</button>')],
    ['a button that only mentions applying', form(NAME + EMAIL + '<button>How to apply</button>')],
  ])('%s', (_name, html) => {
    expect(count(html)).toBe(0);
  });
});

describe('a form on a page with no file and no word of applying gives 0', () => {
  it.each([
    ['LinkedIn in the profile settings', '<h1>Settings</h1>' + form(NAME + EMAIL + input('LinkedIn URL', 'name="linkedin"') + '<button>Save</button>')],
    ['an event sign-up', '<h1>Register for the summit</h1>' + form(NAME + EMAIL + input('Current company', 'name="company"') + '<button>Register</button>')],
    ['a sales demo', '<h1>Book a demo</h1>' + form(NAME + EMAIL + input('Current employer', 'name="employer"') + '<button>Submit application</button>')],
    ['words that only look like it', '<h1>Applications and CVs, applied</h1>' + form(NAME + input('LinkedIn', 'name="li"'))],
    ['a word that ends like one', '<h1>Reapply or mcv</h1>' + form(NAME + input('LinkedIn', 'name="li"'))],
  ])('%s', (_name, html) => {
    expect(count(html, 'Acme')).toBe(0);
  });
  const bare = form(NAME + input('LinkedIn', 'name="li"'));
  it.each([
    ['a heading', () => count('<h2>Apply for this job</h2>' + bare, 'Acme')],
    ['a legend', () => count('<fieldset><legend>Your application</legend></fieldset>' + bare, 'Acme')],
    ['a label', () => count(form(NAME + input('LinkedIn', 'name="li"') + input('CV link', 'name="u"')), 'Acme') - 1],
    ['the title', () => count(bare, 'Résumé - Acme')],
    ['the address', () => {
      count(bare, 'Acme');
      history.replaceState(null, '', '/acme/123/apply');
      return hasForm(document);
    }],
    ['a file to attach', () => count(form(NAME + input('LinkedIn', 'name="li"', 'file')), 'Acme')],
  ])('%s is enough', (_name, read) => {
    expect(read()).toBe(2);
  });
});

describe('applications give their number of questions', () => {
  const lever = form(
    input('Resume/CV', 'name="resume"', 'file') + input('Full name', 'name="name"') + input('Email', 'name="email"', 'email') +
      input('LinkedIn URL', 'name="urls[LinkedIn]"'),
    'id="application-form" method="post"',
  );
  const greenhouse = form(
    input('First Name', 'id="first_name"') + input('Last Name', 'id="last_name"') + input('Email', 'id="email"') +
      '<div role="group" aria-labelledby="u"><span id="u">Resume/CV</span><input type="file" id="resume"></div>' +
      '<input aria-hidden="true" tabindex="-1" required>',
    'id="application-form"',
  );
  const ashby = `${ASHBY_CSS}<div>${Object.values(ASHBY_LIVE).join('')}</div>`;

  it('a Lever form', () => expect(count(lever, 'Acme')).toBe(4));
  it('a Greenhouse form, without its hidden helper', () => expect(count(greenhouse, 'Acme')).toBe(4));
  // Ashby's application page ends /application; its questions alone carry neither a file nor the word.
  it('Ashby\'s live questions at their address', () => {
    count(ashby, 'Acme');
    history.replaceState(null, '', '/acme/1b2c/application');
    expect(hasForm(document)).toBeGreaterThanOrEqual(3);
  });
  it('Lever\'s live questions at their address', () => {
    count(`${LEVER_CSS}<form id="application-form">${Object.values(LEVER_LIVE).join('')}</form>`, 'Acme');
    history.replaceState(null, '', '/acme/1b2c/apply');
    expect(hasForm(document)).toBeGreaterThanOrEqual(3);
  });
  it('a Greenhouse old board', () => expect(count(form(NAME + EMAIL, 'id="application_form"'))).toBe(2));
  it('Ashby\'s live questions, with no form element', () => expect(count(ashby)).toBeGreaterThanOrEqual(3));
  it.each([
    ['a field that asks for a resume', form(NAME + input('Attach', 'name="_systemfield_resume"', 'file'))],
    ['a LinkedIn question', form(NAME + input('LinkedIn profile', ''))],
    ['work authorisation', form(NAME + input('Are you authorized to work in the US?', ''))],
    ['an email and a document upload', form(EMAIL + input('Attach', 'accept=".pdf,.docx"', 'file'))],
    ['an email and a Submit application button', form(NAME + EMAIL + '<button> Submit application </button>')],
    ['an email and an input Apply now', form(NAME + EMAIL + '<input type="submit" value="Apply now">')],
    ['the same outside any form', NAME + input('LinkedIn', 'name="li"')],
  ])('%s', (_name, html) => {
    expect(count(html)).toBe(2);
  });
  it('one question of Ashby\'s is enough', () => expect(count('<div data-field-path="x"><input name="a"></div>')).toBe(1));
  it('counts a radio group once, and only the application\'s box', () => {
    const radios = '<input type="radio" name="s" value="1"><input type="radio" name="s" value="2">';
    expect(count(form(EMAIL + '<button>Subscribe</button>') + form(input('LinkedIn', 'name="l"') + radios))).toBe(2);
  });
  it('leaves out what is not shown or cannot be used', () => {
    const base = input('LinkedIn', 'name="l"') + NAME;
    const hidden = `<div style="display:none">${input('Extra', 'name="e"')}</div><input name="d" disabled><input type="hidden" name="h">` +
      '<input name="v" style="visibility:hidden">';
    expect(count(form(base + hidden))).toBe(2);
  });
  it('a file input the page styled away counts while its label shows', () => {
    const file = '<input type="file" id="f" name="resume" style="display:none">';
    expect(count(form(NAME + `<label for="f">Upload</label>${file}`))).toBe(2);
    expect(count(form(NAME + input('LinkedIn', 'name="l"') + `<div style="display:none">${file}</div>`))).toBe(2);
    expect(count(form(NAME + input('LinkedIn', 'name="l"') + '<input name="t" style="display:none">'))).toBe(2);
  });
  it('writes, stamps and scrolls nothing', () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    document.body.innerHTML = lever;
    const before = document.body.innerHTML;
    hasForm(document);
    expect([document.body.innerHTML, scrolled.mock.calls.length]).toEqual([before, 0]);
  });
});

describe('watchForm', () => {
  const said: number[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    said.length = 0;
    document.body.innerHTML = '';
  });
  afterEach(() => vi.useRealTimers());
  const add = async (html: string) => {
    document.body.insertAdjacentHTML('beforeend', html);
    await vi.advanceTimersByTimeAsync(0);
  };
  const APPLICATION = form(NAME + input('Resume', 'name="l"'));

  it('says 0 at once, then each change after 500 ms of quiet, and nothing when the number stands', async () => {
    watchForm((n) => said.push(n));
    expect(said).toEqual([0]);
    await add(APPLICATION);
    await vi.advanceTimersByTimeAsync(499);
    expect(said).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(said).toEqual([0, 2]);
    await add('<p>more</p>');
    await vi.advanceTimersByTimeAsync(600);
    expect(said).toEqual([0, 2]);
  });
  it('does not wait for quiet longer than 2 s', async () => {
    watchForm((n) => said.push(n));
    await add(APPLICATION);
    for (let t = 0; t < 1_900; t += 100) {
      await add('<i></i>');
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(said).toEqual([0]);
    await add('<i></i>');
    await vi.advanceTimersByTimeAsync(100);
    expect(said).toEqual([0, 2]);
  });
  it('says it again when the page comes back from the back/forward cache', () => {
    // Its own list: the watchers of the tests above still hear the window.
    const own: number[] = [];
    watchForm((n) => own.push(n));
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    expect(own).toEqual([0]);
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(own).toEqual([0, 0]);
  });
  it('stopped, it hears no change and no return, and leaves no timer', async () => {
    const own: number[] = [];
    vi.clearAllTimers();
    const stop = watchForm((n) => own.push(n));
    await add(APPLICATION);
    stop();
    await add(APPLICATION);
    await vi.advanceTimersByTimeAsync(3_000);
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(own).toEqual([0]);
  });
  it('orphaned, it checks no more', async () => {
    const own: number[] = [];
    const alive = vi.fn(() => true);
    // The watchers of the tests above still hear the document: what this one does is read from its own `alive`.
    watchForm((n) => own.push(n), alive);
    vi.clearAllTimers();
    alive.mockReturnValue(false);
    await add(APPLICATION);
    await vi.advanceTimersByTimeAsync(3_000);
    alive.mockClear();
    await add(APPLICATION);
    await vi.advanceTimersByTimeAsync(3_000);
    dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(own).toEqual([0]);
    expect(alive).not.toHaveBeenCalled();
  });
  it('stopped before the page loaded, it still reports that one load', () => {
    const ready = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    const own: number[] = [];
    watchForm((n) => own.push(n))();
    expect(own).toEqual([]);
    dispatchEvent(new Event('load'));
    expect(own).toEqual([0]);
    document.body.innerHTML = APPLICATION;
    dispatchEvent(new Event('load'));
    expect(own).toEqual([0]);
    ready.mockRestore();
  });
});
