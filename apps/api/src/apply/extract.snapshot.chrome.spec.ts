// Pins what readPage reads off every ATS-shaped test page today: each field's label, required flag and kind, and the
// required custom controls it cannot read. Generated at main before any reader change, so a later change that moves a
// label or a flag fails here and must say so.
import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { ATS_PAGES } from './test/ats-pages';
import { cold, withGated } from './test/forms';

const PINNED: Record<
  string,
  { fields: [string, boolean, string][]; unread: string[] }
> = {
  '/gh/post': { fields: [], unread: [] },
  '/gh/apply': {
    fields: [
      ['First Name *', true, 'text'],
      ['Last Name *', true, 'text'],
      ['Email *', true, 'text'],
      ['Phone', false, 'tel'],
      ['Attach', true, 'file'],
      ['Cover Letter', false, 'textarea'],
      ['LinkedIn Profile', false, 'text'],
      [
        'Are you legally authorized to work in the United States? *',
        true,
        'select',
      ],
      [
        'Will you now or in the future require sponsorship for employment visa status? *',
        true,
        'select',
      ],
      ['How did you hear about this job?', false, 'select'],
      ['Why do you want to work at Acme? *', true, 'textarea'],
      ['Gender', false, 'select'],
      ['Are you Hispanic/Latino?', false, 'select'],
      ['Veteran Status', false, 'select'],
      ['Disability Status', false, 'select'],
    ],
    unread: [],
  },
  '/lever/post': { fields: [], unread: [] },
  '/lever/apply': {
    fields: [
      ['Full name ✱', true, 'text'],
      ['Email ✱', true, 'email'],
      ['Phone', false, 'text'],
      ['Current company', false, 'text'],
      ['LinkedIn URL', false, 'text'],
      ['Resume/CV ✱', true, 'file'],
      ['Are you currently authorized to work in the US?', true, 'radio'],
      ['Additional information', false, 'textarea'],
      ['Gender', false, 'select'],
      ['Race', false, 'select'],
      ['Veteran status', false, 'select'],
    ],
    unread: [],
  },
  '/wd/post': { fields: [], unread: [] },
  '/wd/apply': {
    fields: [
      ['Country *', true, 'select'],
      ['Legal Name - First Name *', true, 'text'],
      ['Legal Name - Last Name *', true, 'text'],
      ['Email Address *', true, 'email'],
      ['Phone Device Type *', true, 'select'],
      ['Phone Number *', true, 'text'],
      ['How Did You Hear About Us? *', true, 'select'],
    ],
    unread: [],
  },
  '/wd/s2': {
    fields: [
      ['Select files', false, 'file'],
      ['Company', false, 'text'],
      ['Job Title', false, 'text'],
    ],
    unread: [],
  },
  '/wd/s3': {
    fields: [
      ['Have you previously worked for Acme? *', true, 'radio'],
      [
        'Are you legally authorized to work in the United States? *',
        true,
        'radio',
      ],
      ['What are your salary expectations? *', true, 'text'],
      ['Reference name', false, 'text'],
    ],
    unread: [],
  },
  '/wd/s4': {
    fields: [
      ['Gender', false, 'select'],
      ['Are you Hispanic/Latino?', false, 'select'],
      ['Veteran Status', false, 'select'],
      ['Disability Status', false, 'select'],
      ['I have read and agree to the terms and conditions *', true, 'checkbox'],
    ],
    unread: [],
  },
  '/js/post': { fields: [], unread: [] },
  '/js/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Email *', true, 'text'],
      ['Years of experience *', true, 'text'],
    ],
    unread: [],
  },
  '/ashby/post': { fields: [], unread: [] },
  '/ashby/application': {
    fields: [
      ['Name', true, 'text'],
      ['Email', true, 'email'],
      ['Resume', true, 'file'],
      ['Location', true, 'text'],
      ['Available from', false, 'date'],
      ['Pronouns', false, 'text'],
    ],
    unread: ['Are you authorized to work in the United States?'],
  },
  '/co2/post': { fields: [], unread: [] },
  '/co2/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Email address *', true, 'text'],
      ['Phone', false, 'text'],
      ['Resume *', true, 'file'],
      ['Why Initech? *', true, 'textarea'],
      ['Gender', false, 'select'],
      ['Race', false, 'select'],
      ['Ethnicity', false, 'select'],
      ['Sexual orientation', false, 'select'],
      ['Transgender', false, 'select'],
      ['Protected veteran status', false, 'select'],
      ['Disability status', false, 'select'],
      ['Date of birth', false, 'text'],
      ['Social Security Number', false, 'text'],
      [
        'Do you identify with any of the following? (select all that apply)',
        false,
        'checkbox',
      ],
    ],
    unread: [],
  },
  '/x/radio/post': { fields: [], unread: [] },
  '/x/radio/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Preferred track *', true, 'radio'],
      ['Email *', true, 'text'],
    ],
    unread: [],
  },
  '/x/file/post': { fields: [], unread: [] },
  '/x/file/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Resume *', true, 'file'],
      ['Portfolio *', true, 'file'],
    ],
    unread: [],
  },
  '/x/sec/post': { fields: [], unread: [] },
  '/x/sec/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Email *', true, 'text'],
      ['Phone *', true, 'text'],
      ['Social Security Number *', true, 'text'],
      ['Date of birth *', true, 'text'],
      ['Years of experience *', true, 'text'],
    ],
    unread: [],
  },
  '/x/clone/post': { fields: [], unread: [] },
  '/x/clone/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Company', false, 'text'],
      ['Email *', true, 'text'],
    ],
    unread: [],
  },
  '/sr/post': { fields: [], unread: [] },
  '/sr/apply': { fields: [], unread: [] },
  '/sr/frame': {
    fields: [
      ['First name *', true, 'text'],
      ['Last name *', true, 'text'],
      ['Email *', true, 'text'],
      ['Resume *', true, 'file'],
    ],
    unread: [],
  },
  '/co/post': { fields: [], unread: [] },
  '/co/apply': {
    fields: [
      ['Full name *', true, 'text'],
      ['Email address *', true, 'text'],
      ['Phone', false, 'text'],
      ['Resume *', true, 'file'],
      ['Why Initech? *', true, 'textarea'],
      ['Gender', false, 'select'],
      ['Race', false, 'select'],
      ['Ethnicity', false, 'select'],
      ['Sexual orientation', false, 'select'],
      ['Transgender', false, 'select'],
      ['Protected veteran status', false, 'select'],
      ['Disability status', false, 'select'],
      ['Date of birth', false, 'text'],
      ['Social Security Number', false, 'text'],
      [
        'Do you identify with any of the following? (select all that apply)',
        false,
        'checkbox',
      ],
      ["I'm not a robot", false, 'checkbox'],
    ],
    unread: [],
  },
};

describe('labels of every ATS-shaped page (R1a)', () => {
  it(
    'match the pinned table',
    () =>
      withGated(
        Object.fromEntries(
          Object.entries(ATS_PAGES).map(([p, html]) => [p, { html }]),
        ),
        {},
        async (f, { page }) => {
          const got: typeof PINNED = {};
          for (const p of Object.keys(ATS_PAGES)) {
            await page.goto(f.url(p));
            const r = await readPage(page, cold);
            got[p] = {
              fields: r.fields.map((x) => [x.label, x.required, x.kind]),
              unread: r.unread,
            };
          }
          expect(got).toEqual(PINNED);
        },
      ),
    60_000,
  );
});
