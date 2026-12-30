// Each vendor's whole application form on its own page, filled against the real API of this checkout (real Chrome).
// See fill-forms.ts.
import { describe, it } from 'vitest';
import { ASHBY_FORM, GH_FORM, LEVER_FORM, wholeForm, setup, type Vendor } from './fill-forms';

describe('whole application forms against the real API (real Chrome)', () => {
  setup();

  it.each<[string, Vendor, boolean]>([
    ['Ashby on its own page', ASHBY_FORM, false],
    ['Lever on its own page', LEVER_FORM, false],
    ['Greenhouse on its own page', GH_FORM, false],
  ])('%s: filled, checked, changed, undone, put back, and sent once by their own Submit', (_name, v, framed) => wholeForm(v, framed), 90_000);
});
