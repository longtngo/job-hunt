// The options page. It is a trusted context, so it reads and writes chrome.storage.local and calls the app
// itself; the address is only ever set here. The field shows the stored address, or DEFAULT_ADDRESS (empty, "not set
// up"), so nothing is sent until the user enters an address (saving one fetches its rules, so plus signs appear
// without Test). The connection section opens on the pairing code, the connected status or the web address, from
// storage alone: no request on load. A pasted or typed code is checked at once; the latest action wins.
import { pairingCode } from '@jh/shared';
import { parseLook } from './content/look';
import { initialView, outcomeOf, render, type Outcome, type Rendered, type View } from './options-view';
import { DEFAULT_ADDRESS, normalizeOrigin } from './origin';
import { acceptRules, storeRulesIfCurrent } from './rules';
import { asFound, asPairing, contactPort, fetchRules, isDesktop, parsePairingCode, testApp, type Found, type Pairing } from './send';
import { TEXTS } from './texts';

function el<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`${selector} is missing from options.html`);
  return found;
}

const address = el<HTMLInputElement>('#address');
const result = el<HTMLParagraphElement>('#result');
const testButton = el<HTMLButtonElement>('#test');
const hiddenList = el<HTMLUListElement>('#hidden');
const pairingBox = el<HTMLDivElement>('#pairing-box');
const addressBox = el<HTMLDivElement>('#address-box');
const pairingField = el<HTMLInputElement>('#pairing');
const pairingResult = el<HTMLDivElement>('#pairing-result');
const pairingLabel = el<HTMLLabelElement>('#pairing-label');
const pairingHelp = el<HTMLParagraphElement>('#pairing-help');
const retryButton = el<HTMLButtonElement>('#retry');
const repasteButton = el<HTMLButtonElement>('#repaste');
const sayStatus = el<HTMLDivElement>('#say-status');
const sayAlert = el<HTMLDivElement>('#say-alert');

document.title = `${TEXTS.appName} - ${TEXTS.pageName}`;
el<HTMLHeadingElement>('#app-name').textContent = TEXTS.appName;
el<HTMLParagraphElement>('#page-name').textContent = TEXTS.pageName;
el<HTMLHeadingElement>('#connection-heading').textContent = TEXTS.connectionHeading;
pairingLabel.textContent = TEXTS.pairingLabel;
pairingField.placeholder = TEXTS.pairingPlaceholder;
pairingHelp.textContent = TEXTS.pairingHelp;
retryButton.textContent = TEXTS.tryAgain;
repasteButton.textContent = TEXTS.repaste;
el<HTMLSpanElement>('#use-web').textContent = TEXTS.useWeb;
el<HTMLSpanElement>('#use-desktop').textContent = TEXTS.useDesktop;
el<HTMLLabelElement>('#address-label').textContent = TEXTS.addressLabel;
el<HTMLParagraphElement>('#address-help').textContent = TEXTS.addressHelp;
testButton.textContent = TEXTS.testButton;
el<HTMLLabelElement>('#look-label').textContent = TEXTS.lookLabel;
el<HTMLParagraphElement>('#look-help').textContent = TEXTS.lookHelp;
const lookSelect = el<HTMLSelectElement>('#look');
for (const [value, label] of [['page', TEXTS.lookPage], ['light', TEXTS.lookLight], ['dark', TEXTS.lookDark]] as const) {
  el<HTMLOptionElement>(`#look option[value="${value}"]`).textContent = label;
}
el<HTMLSpanElement>('#show-plus-label').textContent = TEXTS.showPlusLabel;
el<HTMLSpanElement>('#show-fill-label').textContent = TEXTS.showFillLabel;
el<HTMLSpanElement>('#show-menu-label').textContent = TEXTS.showMenuLabel;
el<HTMLHeadingElement>('#hidden-heading').textContent = TEXTS.hiddenHeading;
el<HTMLHeadingElement>('#fill-heading').textContent = TEXTS.fillMenu;
const saidYes = el<HTMLSpanElement>('#said-yes');
const forgetButton = el<HTMLButtonElement>('#forget-sites');
forgetButton.textContent = TEXTS.forgetSites;

type Stored = { pairing?: unknown; found?: unknown; address?: string; hidden?: string[]; look?: string; showPlus?: boolean; showFill?: boolean; showMenu?: boolean; fillSites?: unknown };

async function read(keys: (keyof Stored)[]): Promise<Partial<Stored>> {
  return (await chrome.storage.local.get(keys)) as Partial<Stored>;
}

function hostnames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((h): h is string => typeof h === 'string') : [];
}

let saying: number | undefined;

/** Both fixed regions are emptied first and filled a task later, so a repeated message is read again. */
function announce(text: string, region: HTMLDivElement): void {
  clearTimeout(saying);
  sayStatus.textContent = '';
  sayAlert.textContent = '';
  saying = window.setTimeout(() => {
    region.textContent = text;
  });
}

function show(text: string, state: '' | 'ok' | 'err'): void {
  result.textContent = text;
  result.className = state;
  announce(text, state === 'err' ? sayAlert : sayStatus);
}

const MARKS = { ok: '\u2713', err: '\u2717', busy: '' } as const;

/** The view on screen. `connected` is desktop mode: only placeView sets it. */
// ponytail: a second Options tab changing the mode is not seen until reload; read storage in the handlers if it matters.
let view: View = 'empty';
/** The number of the newest action. An older one that resumes finds it changed and stops: the latest wins. */
let seq = 0;
/**
 * What the pairing box shows, and what it goes back to when a newer action cancels a running check or the field is
 * emptied. In the connected view that is always a connected outcome: a failed code does not undo the connection.
 */
let shown: Outcome | null = null;
let settled: Outcome | null = null;
/** The last code text checked, so leaving the field does not check it twice. */
let lastChecked = '';
/** The pairing of the newest check, which Try again checks again. */
let lastTried: Pairing | null = null;

/** Draws an outcome into the pairing box, or empties it for null. Text only, never markup. */
function draw(outcome: Outcome | null): Rendered | null {
  shown = outcome;
  const r = outcome && render(outcome);
  retryButton.hidden = outcome?.kind !== 'unreachable';
  pairingHelp.hidden = outcome !== null;
  pairingResult.hidden = r === null;
  pairingResult.className = r?.tone ?? '';
  if (r?.tone === 'err') {
    pairingField.setAttribute('aria-invalid', 'true');
    pairingField.setAttribute('aria-describedby', 'pairing-result');
  } else {
    pairingField.removeAttribute('aria-invalid');
    pairingField.removeAttribute('aria-describedby');
  }
  if (r === null) {
    pairingResult.replaceChildren();
    return r;
  }
  const bold = document.createElement('b');
  bold.textContent = r.title;
  const body = document.createElement('div');
  body.append(bold);
  for (const line of r.lines) body.append(document.createElement('br'), line);
  pairingResult.replaceChildren(body);
  if (MARKS[r.tone] !== '') {
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = MARKS[r.tone];
    pairingResult.prepend(mark);
  }
  return r;
}

function say(r: Rendered): void {
  announce([r.title, ...r.lines].join(' '), r.live === 'alert' ? sayAlert : sayStatus);
}

/** The field of a running check is read-only, which is also how one is recognised. */
function busy(on: boolean): void {
  pairingField.readOnly = on;
  if (on) pairingField.setAttribute('aria-busy', 'true');
  else pairingField.removeAttribute('aria-busy');
}

/** Starts an action: a running check is now superseded, so its box goes back to what it showed before. */
function begin(): number {
  if (pairingField.readOnly) {
    busy(false);
    draw(settled);
  }
  return ++seq;
}

/** Ends a check: shows the outcome, reads it out and moves focus to what the person does next. */
function conclude(outcome: Outcome | null): void {
  busy(false);
  if (view !== 'connected') settled = outcome; // connected: runCheck settled it at commit
  const r = draw(outcome);
  if (!r) return;
  say(r);
  if (!r.focus) return;
  if (r.focus !== 'field') el<HTMLElement>(`#${r.focus}`).focus();
  else {
    pairingField.focus();
    pairingField.select();
  }
}

/** Puts the box for this view on top and the other one in its fold, with both folds closed. */
function placeView(next: View): void {
  view = next;
  const web = view === 'web';
  const webFold = el<HTMLDetailsElement>('#web-fold');
  const deskFold = el<HTMLDetailsElement>('#desk-fold');
  el<HTMLHeadingElement>('#connection-heading').after(web ? addressBox : pairingBox);
  (web ? deskFold : webFold).append(web ? pairingBox : addressBox);
  webFold.open = false;
  deskFold.open = false;
  webFold.hidden = web;
  deskFold.hidden = !web;
  pairingBox.hidden = false;
  for (const node of [pairingLabel, pairingField]) node.hidden = view === 'connected';
  repasteButton.hidden = view !== 'connected';
}

async function runCheck(pairing: Pairing, mine: number): Promise<void> {
  lastTried = pairing;
  busy(true);
  const checking = draw({ kind: 'checking' });
  if (checking) say(checking);
  const origin = `http://127.0.0.1:${pairing.port}`;
  const r = await testApp({ address: origin, pairing });
  const previous = (await read(['address'])).address;
  if (mine !== seq) return;
  const outcome = outcomeOf(r, pairing);
  if (!r.ok) {
    conclude(outcome);
    return;
  }
  // Every write is issued here, after the one check, so a newer action never leaves half of them.
  const written = Promise.all([
    chrome.storage.local.set({ address: origin, pairing, ...(r.found && { found: r.found }) }),
    // Rules go only when the address changes, even if the mode did (web to desktop on the same port).
    chrome.storage.local.remove(['rulesTriedAt', ...(r.found ? [] : ['found']), ...(previous !== origin ? ['rules', 'rulesAt'] : [])]),
  ]);
  address.value = origin;
  result.textContent = '';
  result.className = '';
  settled = outcome;
  placeView('connected');
  try {
    await written;
    const rules = acceptRules(r.rules);
    if (mine === seq && rules.length > 0) await storeRulesIfCurrent({ origin, key: pairing.key }, rules);
    if (mine === seq) conclude(outcome);
  } finally {
    if (mine === seq) busy(false); // a failed write must not leave the field locked; a newer check keeps its own lock
  }
}

/** Checks a pasted or typed code. */
async function check(text: string): Promise<void> {
  lastChecked = text.trim();
  const mine = begin();
  const pairing = parsePairingCode(lastChecked);
  if (pairing) await runCheck(pairing, mine);
  else if (lastChecked === '' && view === 'connected') draw(settled);
  else conclude(lastChecked === '' ? null : { kind: 'not-a-code' });
}

/** Checks the code that just failed again, never the stored one: that may be the code the user means to replace. */
async function tryAgain(): Promise<void> {
  pairingField.focus(); // the button is about to be hidden
  if (lastTried) await runCheck(lastTried, begin());
}

/** The app moved while this page is open: the worker stored where it found it. */
async function showMoved(found: Found): Promise<void> {
  const stored = await read(['address', 'pairing']);
  // A running check's own result wins.
  if (pairingField.readOnly || !isDesktop(stored) || stored.pairing.key !== found.key) return;
  settled = { kind: 'connected', port: found.port, moved: true };
  const r = draw(settled);
  if (r) say(r); // focus stays where the person has it
}

/**
 * Stores a web address. A different address drops the rules the old one gave: they came from another app, and keeping
 * them when the new app's list is empty or its fetch fails would show plus signs for the wrong app (the design is silent
 * on this; decided here). Saving the same address again keeps them. The pairing's own port drops the pairing, so the web
 * fold never flips into desktop mode. `rulesTriedAt` goes too: the worker's earlier stamp would hold its retry back for
 * 5 minutes if the fetch that follows fails or lists nothing.
 */
function adoptAddress(origin: string, stored: Partial<Stored>, drop: string[] = []): Promise<unknown> {
  return Promise.all([
    chrome.storage.local.set({ address: origin }),
    chrome.storage.local.remove([
      'rulesTriedAt',
      ...drop,
      ...(stored.address !== origin ? ['rules', 'rulesAt'] : []),
      ...(isDesktop({ address: origin, pairing: stored.pairing }) ? ['pairing'] : []),
    ]),
  ]);
}

/** Saves what the field holds. An address that fails the check is shown as a refusal and never saved. */
async function saveAddress(): Promise<void> {
  if (view === 'connected') return; // desktop mode: only a passing Test leaves it
  const mine = begin();
  const checked = normalizeOrigin(address.value.trim());
  if (!checked.ok) {
    show(TEXTS.badAddress, 'err');
    return;
  }
  const stored = await read(['address', 'pairing']);
  // A newer action (a quick Test) does not cancel the save, but a check that has connected since does.
  if ((view as View) === 'connected') return;
  if (mine === seq) show('', ''); // not over a newer action's message
  // Fetch now so plus signs appear without the user pressing Test.
  await adoptAddress(checked.origin, stored);
  const accepted = acceptRules(await fetchRules(checked.origin));
  if (mine === seq && accepted.length > 0) await storeRulesIfCurrent({ origin: checked.origin, key: null }, accepted);
}

/** A web address passed Test in desktop mode: the address goes on top, the kept code into the desktop fold. */
function leaveDesktop(origin: string, pairing: unknown): void {
  const kept = isDesktop({ address: origin, pairing }) ? undefined : asPairing(pairing);
  pairingField.value = kept ? pairingCode(kept.port, kept.key) : '';
  settled = null;
  placeView('web');
  draw(null);
}

async function runTest(): Promise<void> {
  const mine = begin();
  const checked = normalizeOrigin(address.value.trim());
  if (!checked.ok) {
    show(TEXTS.badAddress, 'err');
    return;
  }
  testButton.disabled = true;
  try {
    const outcome = await testApp({ address: checked.origin });
    const stored = await read(['address', 'pairing']);
    if (mine !== seq) return;
    if (!outcome.ok) {
      show(outcome.reason, 'err');
      return;
    }
    // Mirrors the worker (background.ts): an empty list is never stored, because that would hide every plus sign.
    const rules = acceptRules(outcome.rules);
    const leaving = view === 'connected';
    const written = adoptAddress(checked.origin, stored, leaving ? ['rules', 'rulesAt', 'found'] : []);
    if (leaving) leaveDesktop(checked.origin, stored.pairing);
    await written;
    if (mine === seq && rules.length > 0) await storeRulesIfCurrent({ origin: checked.origin, key: null }, rules);
    if (mine === seq) show(`${TEXTS.answered}. ${TEXTS.reloadAppTab}`, 'ok');
  } finally {
    testButton.disabled = false;
    // Disabling or moving the button drops its focus on the body.
    if (document.activeElement === document.body) testButton.focus();
  }
}

/** How many sites have a "yes" to a fill. Forgetting them touches no run: the next press asks again. */
async function renderSites(): Promise<void> {
  const n = hostnames((await read(['fillSites'])).fillSites).length;
  saidYes.textContent = n === 0 ? TEXTS.noSites : TEXTS.saidYes(n);
  forgetButton.hidden = n === 0;
}

async function forgetSites(): Promise<void> {
  await chrome.storage.local.remove('fillSites');
  await renderSites();
  saidYes.focus(); // the button is gone
  announce(TEXTS.noSites, sayStatus);
}

async function renderHidden(): Promise<void> {
  const list = hostnames((await read(['hidden'])).hidden);
  hiddenList.replaceChildren();
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = `${TEXTS.noHiddenSites} - ${TEXTS.hiddenHint}`;
    hiddenList.append(empty);
    return;
  }
  for (const site of list) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = site;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = TEXTS.showAgain;
    button.addEventListener('click', () => {
      void showAgain(site);
    });
    item.append(name, button);
    hiddenList.append(item);
  }
}

async function showAgain(site: string): Promise<void> {
  const list = hostnames((await read(['hidden'])).hidden);
  await chrome.storage.local.set({ hidden: list.filter((h) => h !== site) });
  await renderHidden();
}

async function init(): Promise<void> {
  const { address: stored, pairing, found } = await read(['address', 'pairing', 'found']);
  address.value = typeof stored === 'string' && stored !== '' ? stored : DEFAULT_ADDRESS;
  address.addEventListener('change', () => {
    void saveAddress();
  });
  testButton.addEventListener('click', () => {
    void runTest();
  });
  pairingField.addEventListener('paste', () => {
    setTimeout(() => void check(pairingField.value)); // the pasted text is in the field only after the event
  });
  pairingField.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !pairingField.readOnly) void check(pairingField.value);
  });
  pairingField.addEventListener('change', () => {
    if (pairingField.value.trim() !== lastChecked) void check(pairingField.value);
  });
  // A refused code is selected whole, ready for the next paste. `click` too: it would otherwise place the cursor.
  for (const type of ['focus', 'click'] as const) {
    pairingField.addEventListener(type, () => {
      if (shown?.kind === 'replaced' || shown?.kind === 'refused' || shown?.kind === 'not-a-code') pairingField.select();
    });
  }
  retryButton.addEventListener('click', () => {
    void tryAgain();
  });
  repasteButton.addEventListener('click', () => {
    pairingLabel.hidden = false;
    pairingField.hidden = false;
    repasteButton.hidden = true;
    pairingField.focus();
    pairingField.select();
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    const moved = asFound(changes['found']?.newValue);
    if (moved) void showMoved(moved);
    if (changes['fillSites']) void renderSites();
  });
  // Placed from the first read and after its handlers: no other view flashes first, and nothing shown is dead.
  const connection = { address: stored, pairing: asPairing(pairing), found: asFound(found) };
  placeView(initialView(connection));
  if (isDesktop(connection)) {
    settled = { kind: 'connected', port: contactPort(connection), moved: false };
    draw(settled);
  } else if (view === 'web' && connection.pairing) pairingField.value = pairingCode(connection.pairing.port, connection.pairing.key);

  lookSelect.value = parseLook((await read(['look'])).look);
  lookSelect.addEventListener('change', () => {
    void chrome.storage.local.set({ look: parseLook(lookSelect.value) });
  });
  // The switches read as on unless stored `false` (absent = on); a change writes the checkbox's value.
  for (const [key, id] of [['showPlus', '#show-plus'], ['showFill', '#show-fill'], ['showMenu', '#show-menu']] as const) {
    const box = el<HTMLInputElement>(id);
    box.checked = (await read([key]))[key] !== false;
    box.addEventListener('change', () => {
      void chrome.storage.local.set({ [key]: box.checked });
    });
  }
  forgetButton.addEventListener('click', () => {
    void forgetSites();
  });
  await renderSites();
  await renderHidden();
  document.body.dataset.ready = '';
}

// eslint-disable-next-line no-restricted-properties -- an extension has no log file: its console is where this is read
init().catch((e: unknown) => console.log('jh options failed', String(e)));
