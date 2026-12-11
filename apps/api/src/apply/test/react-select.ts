// Greenhouse's react-select dropdowns and Attach uploads, from the pages saved read-only on 2026-12-03 (greenhouse-zinnia,
// -grafanalabs, -hook in ~/reports/job-hunt/2026-12/2026-12-03/2026-12-03-ats-capture/; nothing clicked there).
// The markup of an empty box, its emotion CSS, the phone fieldset and the upload groups are the saved page's own.
// MIMIC (react-select is not installed here): the page script below replays react-select 5.10.2's behaviour from its
// source (Select.tsx onKeyDown / onControlMouseDown / renderPlaceholderOrValue / renderMenu / renderFormField, filters.ts
// createFilter): ArrowDown opens the menu, typing filters "contains, any case", a click picks and closes, a multi hides
// what it holds, Backspace or Delete on an empty input pops a multi's last value (clears a clearable single), Escape
// closes, blur closes and clears the typed text. The CSS of a value, the menu and the options is react-select's default
// theme written by hand (their emotion hashes were never on a saved page), as are Greenhouse's `.visually-hidden` and
// the phone widget's `.iti__hide` (its stylesheets were not saved). The live region's announcements are not replayed.

export type RsBox = {
  id: string;
  label: string;
  required?: boolean;
  options: string[];
  multi?: boolean;
  /** Lists nothing until text is typed, then the options containing it after `delay` ms (Location (City)). */
  async?: boolean;
  delay?: number;
  clearable?: boolean;
  /** What the box holds when the page loads. */
  value?: string[];
  /** react-select's default is to hide a multi's held options from its menu. */
  hideSelected?: boolean;
  /** The text a single box shows for an option, when not the option's own (formatOptionLabel: "+1" for "Canada +1"). */
  shown?: Record<string, string>;
  /** An async box whose lookup is a POST to this path (its JSON array reply is the list); a failed POST lists nothing. */
  lookup?: string;
  /** A page handler: after the box's first pick, the next focus on another field sets the box to this option. */
  drift?: string;
  /** The menu renders its options again with one more, different option every 50 ms while open, so it never settles. */
  churn?: boolean;
  /** After the box's first pick, the page renames its question to this (the reader stamps it anew). */
  relabel?: string;
  /** With `relabel`: the legend of the box's fieldset is renamed to this too (the question moves into another person's section). */
  resection?: string;
  /** Once the menu first closes, the page replaces the box's options with these. */
  swap?: string[];
  /** The menu's options arrive in steps: on the first open, each of these is appended `step` ms after the one before. */
  incremental?: string[];
  step?: number;
  /** A click on option X sets the box to wrong[X] instead (a page handler that moves the box). */
  wrong?: Record<string, string>;
  /** A static box whose menu shows react-select's "Loading..." notice for this many ms after it first opens, then its options. */
  slow?: number;
  /** The box's input is removed from the page on its first ArrowDown (listing it fails). */
  vanish?: boolean;
  /** A pick shows in the box only this many ms after the click (the menu closes at once). */
  lateShow?: number;
  /** A multi's click also adds this value (a page handler adding one of its own). */
  alsoAdds?: string;
  /** react-select's escapeClearsValue: Escape on a closed clearable box clears it. */
  escapeClears?: boolean;
};

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\n/g, '&#10;');
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const CSS = `<style>
.remix-css-b62m3t-container{position:relative;box-sizing:border-box;}
.remix-css-7pg0cj-a11yText{z-index:9999;border:0;clip:rect(1px, 1px, 1px, 1px);height:1px;width:1px;position:absolute;overflow:hidden;padding:0;white-space:nowrap;}
.remix-css-13cymwt-control{align-items:center;cursor:default;display:flex;flex-wrap:wrap;justify-content:space-between;min-height:38px;outline:0!important;position:relative;transition:all 100ms;background-color:hsl(0, 0%, 100%);border-color:hsl(0, 0%, 80%);border-radius:4px;border-style:solid;border-width:1px;box-sizing:border-box;}
.remix-css-hlgwow{align-items:center;display:grid;flex:1;flex-wrap:wrap;position:relative;overflow:hidden;padding:2px 8px;box-sizing:border-box;}
.remix-css-1jqq78o-placeholder{grid-area:1/1/2/3;color:hsl(0, 0%, 50%);margin-left:2px;margin-right:2px;box-sizing:border-box;}
.remix-css-19bb58m{visibility:visible;flex:1 1 auto;display:inline-grid;grid-area:1/1/2/3;grid-template-columns:0 min-content;margin:2px;padding-bottom:2px;padding-top:2px;color:hsl(0, 0%, 20%);box-sizing:border-box;}.remix-css-19bb58m:after{content:attr(data-value) " ";visibility:hidden;white-space:pre;grid-area:1/2;font:inherit;min-width:2px;border:0;margin:0;outline:0;padding:0;}
.remix-css-1wy0on6{align-items:center;align-self:stretch;display:flex;flex-shrink:0;box-sizing:border-box;}
.remix-css-1a0ro4n-requiredInput{opacity:0;pointer-events:none;position:absolute;bottom:0;left:0;right:0;width:100%;}
.select__value-container--is-multi.select__value-container--has-value{display:flex}
.rs-single{grid-area:1/1/2/3;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:hsl(0, 0%, 20%);margin-left:2px;margin-right:2px}
.rs-multi{display:flex;min-width:0;background-color:hsl(0, 0%, 90%);border-radius:2px;margin:2px}
.rs-mlabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:2px;color:hsl(0, 0%, 20%);font-size:85%;padding:3px 3px 3px 6px}
.rs-mremove{align-items:center;display:flex;border-radius:2px;padding:0 4px}
.rs-clear{display:flex;padding:8px;color:hsl(0, 0%, 80%)}
.rs-menu{top:100%;position:absolute;width:100%;z-index:1;background-color:#fff;border-radius:4px;box-shadow:0 0 0 1px hsla(0, 0%, 0%, 0.1), 0 4px 11px hsla(0, 0%, 0%, 0.1);margin:8px 0}
.rs-list{max-height:300px;overflow-y:auto;position:relative;padding:4px 0}
.rs-option{cursor:default;display:block;width:100%;user-select:none;box-sizing:border-box;padding:8px 12px}
.rs-option.select__option--is-focused{background-color:#DEEBFF}
.rs-notice{color:hsl(0, 0%, 60%);padding:8px 12px;text-align:center}
.visually-hidden{clip:rect(0 0 0 0);clip-path:inset(50%);height:1px;overflow:hidden;position:absolute;white-space:nowrap;width:1px}
.iti__hide{display:none}
</style>`;

const X = '<svg height="14" width="14" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M14.348 14.849l-4.849-4.849 4.849-4.849-1.5-1.5-4.849 4.849-4.849-4.849-1.5 1.5 4.849 4.849-4.849 4.849 1.5 1.5 4.849-4.849 4.849 4.849z"></path></svg>';

/** react-select's behaviour, once per page; `RS(box)` after each box's markup wires it. */
const RUNTIME = `<script>
window.RS = (o) => {
  const input = document.getElementById(o.id);
  const ic = input.parentElement, vc = ic.parentElement, control = vc.parentElement, shell = control.parentElement.parentElement;
  const ind = control.querySelector('.select__indicators');
  const pre = 'react-select-' + o.id;
  const hide = o.hideSelected ?? !!o.multi;
  const st = { value: [...(o.value || [])], open: false, focus: 0, typed: '', loading: false, found: [], t: 0 };
  const matches = (x) => (x + ' ' + x).toLowerCase().includes(st.typed.trim().toLowerCase());
  const listed = () => (o.async ? st.found : o.slow && !st.loaded ? [] : o.options.filter(matches)).filter((x) => !(hide && st.value.includes(x)));
  const el = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const pick = (v) => {
    input.dataset.picks = String(Number(input.dataset.picks || 0) + 1);
    console.log('rs-pick ' + o.id);
    if (o.wrong && o.wrong[v] !== undefined) v = o.wrong[v];
    const set = () => { st.value = !o.multi ? [v] : st.value.includes(v) ? st.value.filter((x) => x !== v) : [...st.value, v, ...(o.alsoAdds ? [o.alsoAdds] : [])]; };
    if (o.lateShow) setTimeout(() => { set(); paint(); }, o.lateShow); else set();
    st.open = false; st.typed = ''; paint();
    if (o.relabel && !st.relabelled) { st.relabelled = true; document.getElementById(o.id + '-label').firstChild.textContent = o.relabel; if (o.resection) document.getElementById(o.id).closest('fieldset').querySelector('legend').textContent = o.resection; }
    if (o.drift && !st.drifted) {
      st.drifted = true;
      document.addEventListener('focusin', function f(e) {
        if (e.target === input) return;
        document.removeEventListener('focusin', f);
        st.value = [o.drift]; paint();
      });
    }
  };
  const paint = () => {
    for (const c of [...vc.children]) if (c !== ic) c.remove();
    if (st.value.length && (o.multi || !st.typed)) {
      for (const v of o.multi ? st.value : st.value.slice(0, 1)) {
        if (!o.multi) { ic.before(el('div', 'select__single-value rs-single', (o.shown || {})[v] ?? v)); continue; }
        const m = el('div', 'select__multi-value rs-multi');
        const r = el('div', 'select__multi-value__remove rs-mremove');
        r.setAttribute('role', 'button'); r.setAttribute('aria-label', 'Remove ' + v); r.innerHTML = ${JSON.stringify(X)};
        r.onmousedown = (e) => e.preventDefault();
        r.onclick = () => { st.value = st.value.filter((x) => x !== v); paint(); };
        m.append(el('div', 'select__multi-value__label rs-mlabel', v), r);
        ic.before(m);
      }
    } else if (!st.typed) {
      const p = el('div', 'select__placeholder remix-css-1jqq78o-placeholder', o.async ? '' : 'Select...');
      p.id = pre + '-placeholder';
      ic.before(p);
    }
    vc.classList.toggle('select__value-container--has-value', st.value.length > 0);
    ic.dataset.value = st.typed;
    if (input.value !== st.typed) input.value = st.typed;
    input.setAttribute('aria-expanded', String(st.open));
    input.setAttribute('aria-describedby', (st.value.length ? '' : pre + '-placeholder ') + o.id + '-error');
    const opts = listed();
    if (st.open) input.setAttribute('aria-controls', pre + '-listbox'); else input.removeAttribute('aria-controls');
    input.setAttribute('aria-activedescendant', st.open && opts[st.focus] !== undefined ? pre + '-option-' + st.focus : '');
    ind.querySelector('.rs-clear')?.remove();
    if (o.clearable && st.value.length) {
      const c = el('div', 'select__indicator select__clear-indicator rs-clear');
      c.setAttribute('aria-hidden', 'true'); c.innerHTML = ${JSON.stringify(X)};
      c.onmousedown = (e) => { e.preventDefault(); st.value = []; input.focus(); paint(); };
      ind.prepend(c);
    }
    if (!st.open && st.wasOpen && o.swap && !st.swapped) { st.swapped = true; o.options = o.swap; }
    st.wasOpen = st.open;
    shell.querySelector(':scope > .select__menu')?.remove();
    if (st.open) {
      const menu = el('div', 'select__menu rs-menu');
      const list = el('div', 'select__menu-list rs-list' + (o.multi ? ' select__menu-list--is-multi' : ''));
      list.setAttribute('role', 'listbox'); list.setAttribute('aria-multiselectable', String(!!o.multi)); list.id = pre + '-listbox';
      opts.forEach((v, i) => {
        const op = el('div', 'select__option rs-option' + (i === st.focus ? ' select__option--is-focused' : ''), v);
        op.id = pre + '-option-' + i; op.tabIndex = -1;
        op.setAttribute('role', 'option'); op.setAttribute('aria-selected', String(st.value.includes(v))); op.setAttribute('aria-disabled', 'false');
        op.onclick = () => pick(v);
        list.append(op);
      });
      const loading = st.loading || (o.slow && !st.loaded);
      if (!opts.length) list.append(el('div', 'select__menu-notice rs-notice select__menu-notice--' + (loading ? 'loading' : 'no-options'), loading ? 'Loading...' : 'No options'));
      menu.onmousedown = (e) => { e.stopPropagation(); e.preventDefault(); input.focus(); };
      menu.append(list);
      control.parentElement.after(menu);
    }
    const req = shell.querySelector(':scope > .remix-css-1a0ro4n-requiredInput');
    if (o.required && !st.value.length && !req) shell.insertAdjacentHTML('beforeend', '<input required="" tabindex="-1" aria-hidden="true" class="remix-css-1a0ro4n-requiredInput" value="">');
    if (st.value.length) req?.remove();
  };
  if (o.churn) setInterval(() => { if (st.open) { o.options = [...o.options, 'Extra ' + o.options.length]; paint(); } }, 50);
  const grow = (rest) => { if (rest.length) setTimeout(() => { o.options = [...o.options, rest[0]]; paint(); grow(rest.slice(1)); }, o.step ?? 150); };
  const open = () => { if (o.slow && !st.slowing) { st.slowing = true; setTimeout(() => { st.loaded = true; paint(); }, o.slow); } if (o.vanish && !st.vanished) { st.vanished = true; setTimeout(() => input.remove(), 0); } if (o.incremental && !st.grown) { st.grown = true; grow(o.incremental); } st.open = true; st.focus = 0; input.dataset.opens = String(Number(input.dataset.opens || 0) + 1); console.log('rs-open ' + o.id); paint(); };
  control.addEventListener('mousedown', (e) => {
    if (e.target.closest('.select__multi-value__remove, .select__clear-indicator')) return;
    if (document.activeElement !== input) { input.focus(); open(); }
    else if (!st.open) open();
    else if (e.target !== input) { st.open = false; st.typed = ''; paint(); }
    if (e.target !== input) e.preventDefault();
  });
  input.addEventListener('blur', () => { st.open = false; st.typed = ''; paint(); });
  input.addEventListener('input', () => {
    st.typed = input.value; st.open = true; st.focus = 0;
    if (o.async) {
      st.loading = !!st.typed.trim(); st.found = [];
      clearTimeout(st.t);
      const done = (found) => { st.loading = false; st.found = found; paint(); };
      if (st.loading && o.lookup) fetch(o.lookup, { method: 'POST', body: st.typed }).then((r) => r.json()).then(done, () => done([]));
      else if (st.loading) st.t = setTimeout(() => done(o.options.filter(matches)), o.delay ?? 300);
    }
    paint();
  });
  shell.addEventListener('keydown', (e) => {
    const n = listed().length;
    switch (e.key) {
      case 'ArrowDown': if (!st.open) open(); else { st.focus = Math.min(st.focus + 1, n - 1); paint(); } break;
      case 'ArrowUp': if (!st.open) open(); else { st.focus = Math.max(st.focus - 1, 0); paint(); } break;
      case 'Enter': if (!st.open || !n) return; pick(listed()[st.focus]); break;
      case 'Escape': if (!st.open) { if (!(o.escapeClears && o.clearable && st.value.length)) return; st.value = []; paint(); break; } st.open = false; st.typed = ''; paint(); break;
      case 'Delete': case 'Backspace':
        if (st.typed) return;
        if (o.multi) st.value = st.value.slice(0, -1); else if (o.clearable) st.value = []; else return;
        paint(); break;
      default: return;
    }
    e.preventDefault();
  });
  paint();
};
</script>`;

/** One react-select box as Greenhouse renders it empty (the saved markup), wired by the mimic. */
export const rsBox = (o: RsBox): string => {
  const id = attr(o.id);
  const star = o.required ? '<span aria-hidden="true">*</span>' : '';
  const flyout = o.async ? '' : '<button type="button" class="icon-button icon-button--sm" aria-label="Toggle flyout" tabindex="-1"></button>';
  return `<div class="select"><div class="select__container"><label id="${id}-label" for="${id}" class="label select__label">${html(o.label)}${star}</label><div class="select-shell remix-css-b62m3t-container"><span id="react-select-${id}-live-region" class="remix-css-7pg0cj-a11yText"></span><span aria-live="polite" aria-atomic="false" aria-relevant="additions text" role="log" class="remix-css-7pg0cj-a11yText"></span><div><div class="select__control remix-css-13cymwt-control"><div class="select__value-container${o.multi ? ' select__value-container--is-multi' : ''} remix-css-hlgwow"><div class="select__placeholder remix-css-1jqq78o-placeholder" id="react-select-${id}-placeholder">${o.async ? '' : 'Select...'}</div><div class="select__input-container remix-css-19bb58m" data-value=""><input class="select__input" style="label:input;color:inherit;background:0;opacity:1;width:100%;grid-area:1 / 2;font:inherit;min-width:2px;border:0;margin:0;outline:0;padding:0" autocapitalize="none" autocomplete="off" autocorrect="off" id="${id}" spellcheck="false" tabindex="0" type="text" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" aria-errormessage="${id}-error" aria-invalid="false" aria-labelledby="${id}-label" aria-required="${!!o.required}" role="combobox" aria-activedescendant="" aria-describedby="react-select-${id}-placeholder ${id}-error" enterkeyhint="done" value=""></div></div><div class="select__indicators remix-css-1wy0on6">${flyout}</div></div></div>${o.required ? '<input required="" tabindex="-1" aria-hidden="true" class="remix-css-1a0ro4n-requiredInput" value="">' : ''}</div></div></div><script>RS(${JSON.stringify(o).replace(/</g, '\\u003c')})</script>`;
};

/** Greenhouse's phone fieldset: the Country box, and the phone widget's country search box in its hidden dialog. */
export const ghPhone = (country: RsBox): string =>
  `<div><fieldset class="phone-input"><legend class="visually-hidden">Phone</legend><div class="phone-input__country">${rsBox(country)}</div><div class="phone-input__phone"><div class="text-input-wrapper"><div class="input-wrapper"><label id="phone-label" for="phone" class="label label">Phone<span aria-hidden="true">*</span></label><div class="iti iti--allow-dropdown iti--show-flags iti--inline-dropdown"><div class="iti__country-container" style="left: 0px;"><button type="button" class="iti__selected-country" aria-expanded="false" aria-label="Select country" aria-haspopup="dialog" aria-controls="iti-0__dropdown-content" title="Select country"><div class="iti__selected-country-primary"><div class="iti__flag iti__globe"></div><div class="iti__arrow" aria-hidden="true"></div></div></button><div id="iti-0__dropdown-content" class="iti__dropdown-content iti__hide " role="dialog" aria-modal="true"><div class="iti__search-input-wrapper"><span class="iti__search-icon" aria-hidden="true"></span><input id="iti-0__search-input" type="search" class="iti__search-input" placeholder="Search" role="combobox" aria-expanded="true" aria-label="Search" aria-controls="iti-0__country-listbox" aria-autocomplete="list" autocomplete="off"><button type="button" class="iti__search-clear iti__hide" aria-label="Clear search" tabindex="-1"></button></div><span class="iti__a11y-text">244 results found</span><div class="iti__no-results iti__hide" aria-hidden="true">No results found</div><ul class="iti__country-list" id="iti-0__country-listbox" role="listbox" aria-label="List of countries"></ul></div></div><input id="phone" class="input input__single-line iti__tel-input" aria-label="Phone" aria-describedby="phone-description phone-error phone-help" aria-invalid="false" aria-errormessage="phone-error" aria-required="true" type="tel" maxlength="255" value="" dir="ltr" autocomplete="off" data-intl-tel-input-id="0" style="padding-left: 6px;"></div></div></div></div></fieldset></div>`;

/** Greenhouse's upload group (the saved markup): the question in the group's label, a visually hidden file input labelled "Attach". */
export const ghUpload = (id: string, label: string, required: boolean, o: { files?: number } = {}): string => {
  const one = (n: string) => `<div class="secondary-button"><div><button type="button" class="btn btn--pill">Attach</button><label class="visually-hidden" for="${n}">Attach</label><input id="${n}" class="visually-hidden" type="file" accept=".pdf,.doc,.docx,.txt,.rtf"></div></div>`;
  const inputs = Array.from({ length: o.files ?? 1 }, (_, i) => one(i ? `${id}_${i}` : id)).join('');
  return `<div class="field-wrapper"><div role="group" aria-labelledby="upload-label-${id}" aria-required="${required}" class="file-upload" data-allow-s3="false"><div id="upload-label-${id}" class="label upload-label">${html(label)}${required ? '<span class="required">*</span>' : ''}</div><div class="file-upload__wrapper"><div class="button-container">${inputs}<div class="secondary-button"><button type="button" class="btn btn--pill" data-testid="${id}-dropbox">Dropbox</button></div><div class="secondary-button"><button type="button" class="btn btn--pill">Google Drive</button></div><div class="secondary-button"><div><button type="button" class="btn btn--pill" data-testid="${id}-text">Enter manually</button><label class="visually-hidden" for="${id}_text">Enter manually</label></div></div><p id="accepted-filetypes" class="file-upload__filetypes">Accepted file types: pdf, doc, docx, txt, rtf</p></div></div></div></div>`;
};

/** The chip Greenhouse shows for a file it already holds (bundle: `div.file-upload__filename`: icon, name, "Remove file"). */
export const ghChip = (name: string): string =>
  `<div class="file-upload__filename"><svg width="16" height="16" aria-hidden="true"><path d="M2 2h12v12H2z"/></svg><span>${html(name)}</span><button type="button" class="btn btn--icon btn--sm" aria-label="Remove file">Remove file</button></div>`;

/** What Greenhouse's resume group becomes once its upload finished (probed live 2026-12-10, signed out): the input is gone, a chip (icon, p.body name, "Remove file") takes the wrapper, and the group keeps aria-required. */
export const ghUploaded = (id: string, label: string, name: string): string =>
  `<div class="field-wrapper"><div role="group" aria-labelledby="upload-label-${id}" aria-required="true" class="file-upload" data-allow-s3="false"><div id="upload-label-${id}" class="label upload-label">${html(label)}<span class="required">*</span></div><div class="file-upload__wrapper"><div class="file-upload__filename"><svg class="svg-icon" aria-hidden="true" height="24" width="24"><path d="M1 1h19v17H1z"/></svg><p class="body body__secondary">${html(name)}</p><button type="button" class="icon-button icon-button--sm" aria-label="Remove file"><svg class="svg-icon" height="20" width="20"><path d="M6 6l12 12"/></svg></button></div></div></div></div>`;

/** The page CSS and the mimic, then `inner` in Greenhouse's GET application form (submitted by its script). */
export const ghPage = (inner: string, o: { form?: (inner: string) => string } = {}): string =>
  `${CSS}${RUNTIME}${(o.form ?? ((i: string) => `<form method="get" action="/apply" id="application-form" class="application--form"><div class="application--questions">${i}</div><button type="submit" class="btn btn--pill">Submit application</button></form>`))(inner)}`;

/** Greenhouse's First Name field (the saved markup). */
export const GH_FIRST_NAME =
  '<div class="field-wrapper"><div class="text-input-wrapper"><div class="input-wrapper"><label id="first_name-label" for="first_name" class="label label">First Name<span aria-hidden="true">*</span></label><input id="first_name" class="input input__single-line" aria-label="First Name" aria-describedby="first_name-description first_name-error first_name-help" aria-invalid="false" aria-errormessage="first_name-error" aria-required="true" type="text" maxlength="255" autocomplete="given-name" value=""></div></div></div>';
