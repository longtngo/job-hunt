// Fill the form into a phone box with its own country picker (backlog 288): the mark crosses the wire, the box ends up
// showing the number with the US code and its country chosen, and a plain box keeps the ten digits. The markup is
// react-phone-number-input 3.4.18's and intl-tel-input 29.5.13's, captured from b288/page; the scripts below are what
// those libraries were measured there to do with the value we write.
import { describe, expect, it } from 'vitest';
import { app, entry, form, NAME, page, setup, start, when } from './fill-run';

/** Each library's own rule for the parts that decide whether its picker is seen. */
const CSS = `<style>
.PhoneInputCountry { position: relative; display: inline-block }
.PhoneInputCountrySelect { position: absolute; top: 0; left: 0; height: 100%; width: 100%; border: 0; opacity: 0 }
.iti { position: relative; display: inline-block }
.iti__hide { display: none }
</style>`;

/** react-phone-number-input's box: the country select on "International" (ZZ) inside the box's own wrapper, at opacity 0. */
const RP =
  `<label for="rp">Phone</label><div class="PhoneInput"><div class="PhoneInputCountry">` +
  `<select name="rpCountry" aria-label="Phone number country" class="PhoneInputCountrySelect">` +
  `<option value="ZZ">International</option><option value="CA">Canada</option><option value="US">United States</option>` +
  `</select></div><input type="tel" id="rp" name="rp" class="PhoneInputInput" autocomplete="tel"></div>`;

/** What react-phone-number-input 3.4.18 was measured to do: a number with no country reads as a foreign one and stays on
 *  International; a number carrying its code picks that country and shows the number with the code. Each script is its own
 *  scope: two on one page both want an `el`, and a second top-level `const` is a syntax error that stops the whole script
 *  (measured: the intl-tel-input one never ran at all until it was wrapped). */
const RP_SCRIPT = `<script>
  (() => {
    const el = document.getElementById('rp'), sel = document.querySelector('.PhoneInputCountrySelect');
    el.addEventListener('input', () => {
      const d = el.value.replace(/\\D/g, '');
      if (d.startsWith('1')) { sel.value = 'US'; el.value = '+1 ' + d.slice(1).replace(/(\\d{3})(\\d{3})(\\d{4})/, '$1 $2 $3'); }
      else { sel.value = 'ZZ'; el.value = '+' + d; }
    });
  })();
</script>`;

/** intl-tel-input's box: `.iti` with its globe (no country chosen) and the hidden country list. */
const ITI =
  `<label for="iti">Mobile phone</label><div class="iti iti--input-container iti--has-country-selector iti--show-flags">` +
  `<div class="iti__country-container"><button type="button" class="iti__selected-country" aria-expanded="false" aria-label="Select country for phone number">` +
  `<span class="iti__selected-country-primary"><span class="iti__flag iti__globe" id="flag"></span><span class="iti__arrow" aria-hidden="true"></span></span>` +
  `<span class="iti__selected-dial-code" id="dial"></span></button>` +
  `<div id="iti-0__country-selector" class="iti__country-selector iti__hide" role="dialog" aria-modal="true">` +
  `<input id="iti-0__search-input" type="search" class="iti__search-input" placeholder="Search" role="combobox" aria-autocomplete="list" autocomplete="off">` +
  `<ul class="iti__country-list" role="listbox" aria-label="List of countries"><li class="iti__country" role="option" data-dial-code="1" data-iso2="us"><div class="iti__flag iti__us"></div><span class="iti__country-name">United States <span class="iti__dial-code">(+1)</span></span></li></ul>` +
  `</div></div><input id="iti" name="iti" type="tel" class="iti__tel-input" autocomplete="tel" inputmode="tel"></div>`;

/** What intl-tel-input 29.5.13 was measured to do: it keeps the number national, holds the country beside it, and shows the
 *  number without the code we wrote (this is what the writer's check has to accept). */
const ITI_SCRIPT = `<script>
  (() => {
    const el = document.getElementById('iti');
    el.addEventListener('input', () => {
      const d = el.value.replace(/\\D/g, '');
      if (d.startsWith('1')) {
        document.getElementById('flag').className = 'iti__flag iti__us';
        document.getElementById('dial').textContent = '+1';
        el.value = d.slice(1).replace(/(\\d{3})(\\d{3})(\\d{4})/, '$1-$2-$3');
      } else el.value = d;
    });
  })();
</script>`;

const BOXES = `${RP}${ITI}<label for="plain">Home phone</label><input type="tel" id="plain" name="plain" maxlength="10">`;

describe('Fill the form into a phone box with no country chosen (real Chrome)', () => {
  setup();

  it('the marked boxes take the US code and pick the country; the plain box keeps the ten digits', async () => {
    app.state.answers = { 'Full name': 'Ada', Phone: '+17135550123', 'Mobile phone': '+17135550123', 'Home phone': '7135550123' };
    const run = await start(form(NAME + CSS + BOXES + RP_SCRIPT + ITI_SCRIPT));
    const done = await when(run, (s) => s.name === 'done', 30_000);

    // The mark reaches the app, and only the box that has the picker.
    const sent = app.state.posts[0];
    expect(sent.filter((f) => f.noCountry === true).map((f) => f.label)).toEqual(['Phone', 'Mobile phone']);

    expect(
      await page.evaluate(() => {
        const at = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
        return {
          rp: at('rp'),
          country: (document.querySelector('.PhoneInputCountrySelect') as HTMLSelectElement).value,
          iti: at('iti'),
          flag: document.getElementById('flag')!.className,
          plain: at('plain'),
        };
      }),
    ).toEqual({ rp: '+1 713 555 0123', country: 'US', iti: '713-555-0123', flag: 'iti__flag iti__us', plain: '7135550123' });

    // Every one of them was written, not left.
    expect(['Phone', 'Mobile phone', 'Home phone'].map((l) => entry(done, l).state)).toEqual(['yours', 'yours', 'yours']);
  }, 60_000);
});