// The reader's mark for a phone box with its own country picker showing no country (backlog 288): the two shapes the
// libraries draw, and the boxes that are not one. Every fixture is the real markup of react-phone-number-input 3.4.18 and
// intl-tel-input 29.5.13, captured from a bundled page (b288/page/probe.mjs), with each library's own CSS for the parts
// that decide whether the picker is seen: the select is at opacity 0 on purpose, and intl-tel-input's list is display:none.
import { describe, expect, it } from 'vitest';
import { cold, on } from './test/forms';
import { readPage } from './extract';

const T = 30_000;

/** The two libraries' own rules, as captured from their stylesheets. */
const CSS = `<style>
.PhoneInput { display: flex; align-items: center }
.PhoneInputCountry { position: relative; display: flex; align-items: center }
.PhoneInputCountrySelect { position: absolute; top: 0; left: 0; height: 100%; width: 100%; z-index: 1; border: 0; opacity: 0 }
.iti { position: relative; display: inline-block }
.iti__hide { display: none }
</style>`;

/** react-phone-number-input's box: the country `<select>` inside the box's own wrapper, laid over the flag at opacity 0.
 *  `picked` null leaves it on "International" (ZZ), the no-country value; a country is that option, selected. */
const rp = (id: string, picked: string | null) =>
  `<label for="${id}">Phone ${id}</label>` +
  `<div class="PhoneInput"><div class="PhoneInputCountry">` +
  `<select name="${id}Country" aria-label="Phone number country" class="PhoneInputCountrySelect">` +
  `<option value="ZZ">International</option><option value="CA">Canada</option><option value="MX">Mexico</option>` +
  (picked === null ? '' : `<option value="${picked}" selected>United States</option>`) +
  `</select></div><input type="tel" id="${id}" name="${id}" class="PhoneInputInput" autocomplete="tel"></div>`;

/** intl-tel-input's box: `.iti` holding the country button (its globe when no country is chosen, a flag class once one is)
 *  and the input, with the country list hidden inside. */
const iti = (id: string, chosen: boolean) =>
  `<label for="${id}">Phone ${id}</label>` +
  `<div class="iti iti--input-container iti--has-country-selector iti--show-flags iti--inline-country-selector">` +
  `<div class="iti__country-container"><button type="button" class="iti__selected-country" aria-expanded="false" aria-label="${chosen ? 'Change country for phone number, currently selected United States (+1)' : 'Select country for phone number'}">` +
  `<span class="iti__selected-country-primary"><span class="iti__flag${chosen ? ' iti__us' : ' iti__globe'}"></span><span class="iti__arrow" aria-hidden="true"></span></span>` +
  `<span class="iti__selected-dial-code">${chosen ? '+1' : ''}</span></button>` +
  `<div id="iti-0__country-selector" class="iti__country-selector iti__hide" role="dialog" aria-modal="true">` +
  `<input id="iti-0__search-input" type="search" class="iti__search-input" placeholder="Search" role="combobox" aria-autocomplete="list" autocomplete="off">` +
  `<ul class="iti__country-list" role="listbox" aria-label="List of countries"><li class="iti__country" role="option" data-dial-code="1" data-iso2="us"><div class="iti__flag iti__us"></div><span class="iti__country-name">United States <span class="iti__dial-code">(+1)</span></span></li></ul>` +
  `</div></div><input id="${id}" name="${id}" type="tel" class="iti__tel-input" autocomplete="tel" inputmode="tel"></div>`;

const page = (inner: string) =>
  `${CSS}<form method="post"><label for="fn">Full name</label><input id="fn" name="fn">${inner}<button type="submit">Submit application</button></form>`;

/** What the read says about each field: its label, its kind and the mark. */
const read = (r: { fields: { label: string; kind: string; noCountry?: boolean }[] }) =>
  r.fields.map((f) => `${f.label}/${f.kind}${f.noCountry === true ? '/no-country' : ''}`);

describe('a phone box with its own country picker (backlog 288)', () => {
  it(
    'react-phone-number-input on International, and intl-tel-input on its globe, are marked; the invisible select is not a field',
    () =>
      on(page(`${rp('a', null)}${iti('b', false)}`), async (p) => {
        const r = await readPage(p, cold);
        expect(read(r)).toEqual(['Full name/text', 'Phone a/tel/no-country', 'Phone b/tel/no-country']);
        // The picker stays out of the list: it is at opacity 0, and only a checkbox, a radio or a file is read through a label.
        expect(r.fields.some((f) => f.kind === 'select')).toBe(false);
      }),
    T,
  );

  it(
    'a country chosen in either library, a plain tel box, a picker of another field beside the box, and a visible country list are not marked',
    () =>
      on(
        page(
          `<label for="a">Phone a</label><input type="tel" id="a" name="a">` + // a plain tel box
            rp('b', 'US') + // react with the United States chosen
            iti('c', true) + // intl-tel-input with a flag class
            `<div><div class="field"><label for="d">Phone d</label><input type="tel" id="d" name="d"></div>` + // a ZZ picker of another field, beside the box in its own wrapper
              `<div class="field"><label for="e">Country e</label><select id="e" name="e"><option value="ZZ">International</option><option value="US">United States</option></select></div></div>` +
            `<label for="f">Country f</label><select id="f" name="f"><option value="United States">United States</option><option value="Canada">Canada</option></select>`, // an ordinary visible country list
        ),
        async (p) => {
          const r = await readPage(p, cold);
          expect(read(r)).toEqual([
            'Full name/text',
            'Phone a/tel',
            'Phone b/tel',
            'Phone c/tel',
            'Phone d/tel',
            'Country e/select',
            'Country f/select',
          ]);
        },
      ),
    T,
  );
});