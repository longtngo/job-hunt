// Each vendor's whole application form framed in a company's page, filled against the real API of this checkout (real Chrome).
// See fill-forms.ts.
import { describe, it } from 'vitest';
import { ASHBY_FORM, GH_FORM, wholeForm, setup, type Vendor } from './fill-forms';

describe('whole application forms against the real API (real Chrome)', () => {
  setup();

  it.each<[string, Vendor, boolean]>([
    ['Greenhouse in a company’s page', GH_FORM, true],
    ['Ashby in a company’s page', ASHBY_FORM, true],
  ])('%s: filled, checked, changed, undone, put back, and sent once by their own Submit', (_name, v, framed) => wholeForm(v, framed), 90_000);
});
