// The three vendors' application forms for test/fill-forms*.chrome.spec.ts: captured markup (apps/api/src/apply/test) plus
// the few system fields in the same shape. Every page keeps each send in window.__sent and says what its framework holds
// in window.held().
import { ASHBY_CSS, ASHBY_LIVE, LEVER_CSS, LEVER_LIVE, ghPage, ghUpload, RS_ROOT, rsReal } from './api-fixtures';

const DOC = `<!doctype html><meta charset="utf-8"><title>Apply</title><style>body{font:15px Arial;margin:0}form{max-width:640px;padding:16px}
input:not([type=radio]):not([type=checkbox]):not([type=file]):not(.select__input),textarea{display:block;width:100%;box-sizing:border-box;margin:6px 0 24px}textarea{height:90px}</style>
<script>window.__sent = []; addEventListener('submit', (e) => { e.preventDefault(); window.__sent.push(window.held()) })</script>`;
const script = (code: string) => `<script>${code.replace(/<\/script/g, '<\\/script')}</script>`;
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

export const WHY = 'Why do you want to work here?';
export const PROUD = 'Tell us about a project you are proud of';

const ashby = (id: string, label: string, control: string, required = true) =>
  `<div data-field-path="${id}"><label class="ashby-application-form-question-title${required ? ' _required_x' : ''}" for="${id}">${label}</label>${control}</div>`;
const ASHBY = [
  ashby('_systemfield_name', 'Name', '<input id="_systemfield_name" name="_systemfield_name" type="text" required>'),
  ashby('_systemfield_email', 'Email', '<input id="_systemfield_email" name="_systemfield_email" type="email" required>'),
  ashby('_systemfield_resume', 'Resume', '<input id="_systemfield_resume" name="_systemfield_resume" type="file">'),
  ashby('phone', 'Phone', '<input id="phone" name="phone" type="tel" required>'),
  ashby('why', WHY, '<textarea id="why" name="why" required></textarea>'),
  ashby('proud', PROUD, '<textarea id="proud" name="proud"></textarea>', false),
  ashby('pay', 'Salary expectations', '<input id="pay" name="pay" type="text">', false),
  ASHBY_LIVE.radio, ASHBY_LIVE.yesno, ASHBY_LIVE.checkboxEthnicity, ASHBY_LIVE.consentRadio,
].join('');

export const ashbyPage = (react: string) =>
  `${DOC}${ASHBY_CSS}<form method="post" action="/sent"><div id="root"></div><button type="submit" id="send">Submit Application</button></form>${script(react)}` +
  script(`const form = Cap.mount(document.getElementById('root'), ${json(ASHBY)}); window.held = () => ({ ...form.held() }); window.redraw = form.rerender;`);

const lever = (label: string, control: string) =>
  `<li class="application-question"><label><div class="application-label">${label}<span class="required">✱</span></div><div class="application-field">${control}</div></label></li>`;
const custom = (label: string, control: string) =>
  `<li class="application-question custom-question"><div><div class="application-label full-width textarea"><div class="text">${label}</div></div><div class="application-field full-width">${control}</div></div></li>`;
const L = LEVER_LIVE;

export const leverPage = () =>
  `${DOC}${LEVER_CSS}<form method="post" action="/sent" id="application-form"><ul>${L.resume}${L.fullName}${lever('Email', '<input type="email" name="email" required>')}${lever('Phone', '<input type="tel" name="phone" required>')}` +
  `${L.location}${L.sponsorRadio}${L.linkedinText}${custom(WHY, '<textarea name="why"></textarea>')}${custom(PROUD, '<textarea name="proud"></textarea>')}` +
  `${custom('What are your salary expectations?', '<input type="text" name="pay">')}${L.pronouns}${L.videoSelect}${L.consentBox}</ul>${L.gender}${L.race}<button type="submit" id="send">Submit application</button></form>` +
  script(`document.querySelector('[name=resume]').onchange = (e) => (document.querySelector('.filename').textContent = e.target.files[0]?.name ?? '');
window.held = () => { const o = {}; for (const [k, v] of new FormData(document.querySelector('form'))) { const x = v instanceof File ? v.name : v; if (x) o[k] = o[k] ? o[k] + ', ' + x : x; } return o; };`);

const gh = (id: string, label: string, control: string, required = true) =>
  `<div class="field-wrapper"><div class="text-input-wrapper"><div class="input-wrapper"><label id="${id}-label" for="${id}" class="label">${label}${required ? '<span aria-hidden="true">*</span>' : ''}</label>${control}</div></div></div>`;
const text = (id: string, label: string, type = 'text', required = true) => gh(id, label, `<input id="${id}" name="${id}" type="${type}" aria-required="${required}">`, required);
const GH = [
  text('first_name', 'First Name'), text('last_name', 'Last Name'), text('email', 'Email', 'email'), text('phone', 'Phone', 'tel'),
  ghUpload('resume', 'Resume/CV', true),
  gh('why', WHY, '<textarea id="why" name="why" aria-required="true"></textarea>'),
  gh('proud', PROUD, '<textarea id="proud" name="proud"></textarea>', false),
  text('pay', 'Desired salary', 'text', false),
  '<div class="field-wrapper"><fieldset><legend>I consent to the processing of my data*</legend><label><input type="checkbox" id="consent" name="consent" required> I agree</label></fieldset></div>',
].join('');

// The two dropdowns are real react-select boxes, Greenhouse-shaped: the fill reads their options from React's props.
export const greenhousePage = (react: string, rs: string) =>
  `${DOC}${ghPage(RS_ROOT, { form: (boxes) => `<form method="post" action="/sent" id="application-form"><div id="root"></div>${boxes}<button type="submit" id="send">Submit application</button></form>` })}` +
  rsReal(rs, [
    { id: 'sponsor', label: 'Will you now or in the future require sponsorship for employment visa status?', required: true, options: ['Yes', 'No'], clearable: true },
    { id: 'gender', label: 'Gender', options: ['Male', 'Female', 'Decline to self-identify'], clearable: true },
  ]) +
  script(react) +
  script(`const form = Cap.mount(document.getElementById('root'), ${json(GH)}); window.redraw = form.rerender;
window.held = () => ({ ...form.held(), ...Object.fromEntries(['sponsor', 'gender'].map((id) => [id + 'Box', document.getElementById(id).closest('.select__control').querySelector('.select__single-value')?.textContent ?? ''])) });`);
