// The options page. It is a trusted context, so it reads and writes chrome.storage.local and calls the app
// itself; the address is only ever set here. The field's initial value is DEFAULT_ADDRESS, never a stored one,
// so nothing reaches that host unless the user presses Test or edits the field and saves it (invariant 7: saving an
// address fetches its rules, so plus signs appear without Test; the field's untouched default is still never sent to).
import { parseLook } from './content/look';
import { DEFAULT_ADDRESS, normalizeOrigin } from './origin';
import { acceptRules, storeRulesIfCurrent } from './rules';
import { fetchRules, testApp } from './send';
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

document.title = `${TEXTS.appName} - ${TEXTS.pageName}`;
el<HTMLHeadingElement>('#app-name').textContent = TEXTS.appName;
el<HTMLParagraphElement>('#page-name').textContent = TEXTS.pageName;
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
el<HTMLSpanElement>('#show-menu-label').textContent = TEXTS.showMenuLabel;
el<HTMLHeadingElement>('#hidden-heading').textContent = TEXTS.hiddenHeading;

type Stored = { address?: string; hidden?: string[]; look?: string; showPlus?: boolean; showMenu?: boolean };

async function read(keys: (keyof Stored)[]): Promise<Partial<Stored>> {
  return (await chrome.storage.local.get(keys)) as Partial<Stored>;
}

function hostnames(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((h): h is string => typeof h === 'string') : [];
}

function show(text: string, state: '' | 'ok' | 'err'): void {
  result.textContent = text;
  result.className = state;
}

/**
 * Stores the address. A different address drops the rules the old one gave: they came from another app, and keeping
 * them when the new app's list is empty or its fetch fails would show plus signs for the wrong app (the design is silent
 * on this; decided here). Saving the same address again keeps them.
 */
async function adoptAddress(origin: string): Promise<void> {
  const previous = (await read(['address'])).address;
  await chrome.storage.local.set({ address: origin });
  if (previous !== origin) await chrome.storage.local.remove(['rules', 'rulesAt']);
}

/** Saves what the field holds. An address that fails the check is shown as a refusal and never saved. */
async function saveAddress(): Promise<void> {
  const checked = normalizeOrigin(address.value.trim());
  if (!checked.ok) {
    show(TEXTS.badAddress, 'err');
    return;
  }
  await adoptAddress(checked.origin);
  show('', '');
  // The install-time refresh stamped `rulesTriedAt` before any address existed, which holds the worker's retry back
  // for 5 minutes: clear it, so a failed fetch below still lets the next `state` request try again, then fetch now so
  // plus signs appear without the user pressing Test.
  await chrome.storage.local.remove('rulesTriedAt');
  const accepted = acceptRules(await fetchRules(checked.origin));
  if (accepted.length > 0) await storeRulesIfCurrent(checked.origin, accepted);
}

async function runTest(): Promise<void> {
  const checked = normalizeOrigin(address.value.trim());
  if (!checked.ok) {
    show(TEXTS.badAddress, 'err');
    return;
  }
  testButton.disabled = true;
  try {
    const outcome = await testApp(checked.origin);
    if (!outcome.ok) {
      show(outcome.reason, 'err');
      return;
    }
    // Mirrors the worker (background.ts): an empty list is never stored, because that would hide every plus sign.
    const rules = acceptRules(outcome.rules);
    await adoptAddress(checked.origin);
    // As in saveAddress: an empty or refused list must not leave the install-time retry stamp holding the worker back.
    await chrome.storage.local.remove('rulesTriedAt');
    if (rules.length > 0) await storeRulesIfCurrent(checked.origin, rules);
    show(`${TEXTS.answered}. ${TEXTS.reloadAppTab}`, 'ok');
  } finally {
    testButton.disabled = false;
  }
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
  const { address: stored, look } = await read(['address', 'look']);
  address.value = typeof stored === 'string' && stored !== '' ? stored : DEFAULT_ADDRESS;
  lookSelect.value = parseLook(look);
  lookSelect.addEventListener('change', () => {
    void chrome.storage.local.set({ look: parseLook(lookSelect.value) });
  });
  // Both switches read as on unless stored `false` (absent = on); a change writes the checkbox's value.
  for (const key of ['showPlus', 'showMenu'] as const) {
    const box = el<HTMLInputElement>(key === 'showPlus' ? '#show-plus' : '#show-menu');
    box.checked = (await read([key]))[key] !== false;
    box.addEventListener('change', () => {
      void chrome.storage.local.set({ [key]: box.checked });
    });
  }
  await renderHidden();
  address.addEventListener('change', () => {
    void saveAddress();
  });
  testButton.addEventListener('click', () => {
    void runTest();
  });
}

init().catch((e: unknown) => console.log('jh options failed', String(e)));