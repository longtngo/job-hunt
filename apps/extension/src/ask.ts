// The once-per-site question (ask.html), in the toolbar popup. What it asks about comes from the worker over the port,
// never from a page. The answer goes back on the same port with the token of this page's address.
import { TEXTS } from './texts';

/** The yes takes no press until this page has been in front this long: a second click aimed elsewhere answers nothing. */
const ARM_MS = 500;
const VENDOR_SITE = /(?:^|\.)(greenhouse\.io|ashbyhq\.com|lever\.co)$/;
/** The board as an address writes it (libs/shared posting.ts); anything else is not shown. */
const BOARD = /^[A-Za-z0-9._-]{1,64}$/;
const BOARD_SHOWN = 40;

const token = new URLSearchParams(location.search).get('t');
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const yes = el<HTMLButtonElement>('yes');
const no = el<HTMLButtonElement>('no');

document.title = TEXTS.appName;
yes.textContent = TEXTS.fillMenu;
no.textContent = TEXTS.notNow;

let drawn = false;
let arming: ReturnType<typeof setTimeout> | undefined;
/** Starts over whenever the page comes or goes: the time counts only while it is shown and focused. */
function arm(): void {
  clearTimeout(arming);
  yes.disabled = true;
  if (drawn && document.hasFocus() && document.visibilityState === 'visible') arming = setTimeout(() => (yes.disabled = false), ARM_MS);
}
addEventListener('focus', arm);
document.addEventListener('visibilitychange', arm);

const port = chrome.runtime.connect({ name: 'jh-ask' });
// The question is over, or the worker that held it is gone.
port.onDisconnect.addListener(() => window.close());
// An open port alone does not keep the worker: it stops after 30 s of quiet, and the question would go with it.
setInterval(() => port.postMessage({}), 20_000);

port.onMessage.addListener((q: { site: string; board?: string; window?: true }) => {
  const site = VENDOR_SITE.exec(q.site)?.[1] ?? q.site;
  const name = q.board !== undefined && BOARD.test(q.board) ? q.board : undefined;
  const long = name !== undefined && name.length > BOARD_SHOWN;
  el('question').textContent = name === undefined ? TEXTS.askSite(site) : TEXTS.askBoard(long ? `${name.slice(0, BOARD_SHOWN)}…` : name, site);
  el('board').textContent = long ? name : '';
  el('board').hidden = !long;
  el('site').textContent = q.site;
  el('sees').textContent = TEXTS.askSees;
  // A window of its own stays up behind others, and Escape does not close it by itself.
  if (q.window) {
    addEventListener('blur', () => window.close());
    addEventListener('keydown', (e) => e.key === 'Escape' && window.close());
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    drawn = true;
    arm();
  }));
});
addEventListener('blur', arm);

const answer = (say: boolean) => (e: Event) => {
  if (e.isTrusted) port.postMessage({ token, yes: say });
};
yes.addEventListener('click', answer(true));
no.addEventListener('click', answer(false));
