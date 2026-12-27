// The page reads without this file. It adds the Mac/Ubuntu switch, Copy, the Windows note and the enlarged pictures.
const all = (selector) => [...document.querySelectorAll(selector)];
const status = document.querySelector('[role="status"]');

if (/Win/.test(navigator.platform)) document.querySelector('.nowin').hidden = false;

const choices = all('.os button');
const choose = (os) => {
  for (const b of choices) b.setAttribute('aria-pressed', String(b.dataset.os === os));
  for (const block of all('.for')) block.hidden = block.dataset.for !== os;
};
for (const b of choices) b.addEventListener('click', () => choose(b.dataset.os));
for (const heading of all('.for h3')) heading.hidden = true;
document.querySelector('.os').hidden = false;
choose(/Linux/.test(navigator.platform) && !/Android|CrOS/.test(navigator.userAgent) ? 'ubuntu' : 'mac');

const copies = all('.cmd button');
let reset;
const resetCopies = () => {
  clearTimeout(reset);
  for (const b of copies) b.textContent = 'Copy';
  status.textContent = '';
};
for (const button of copies) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    const code = button.parentNode.querySelector('code');
    let copied = true;
    try {
      await navigator.clipboard.writeText(code.textContent);
    } catch {
      copied = false;
      getSelection().selectAllChildren(code);
    }
    resetCopies();
    button.textContent = copied ? 'Copied' : 'Selected';
    status.textContent = copied ? 'Command copied' : 'Could not copy. The command is selected.';
    reset = setTimeout(resetCopies, 2500);
  });
}

const dialog = document.querySelector('dialog');
const pan = dialog.querySelector('.pan');
let opener;
let stuck;
const back = () => {
  history.back();
  // nothing before this entry: Back does nothing, so make it a plain one
  clearTimeout(stuck);
  stuck = setTimeout(() => {
    if (history.state?.big && !dialog.open) history.replaceState(null, '');
  }, 1000);
};
// close to real size: show the whole width; otherwise keep it readable and let it scroll
const fit = () => {
  const img = pan.querySelector('img');
  if (img) img.classList.toggle('fit', Number(img.getAttribute('width')) <= 1.25 * pan.clientWidth);
};
const open = (shot) => {
  // still on a picture's entry: it is open, or our Back has not landed yet
  if (history.state?.big) return;
  opener = shot;
  const picture = shot.querySelector('picture').cloneNode(true);
  const img = picture.querySelector('img');
  dialog.setAttribute('aria-label', img.alt);
  dialog.querySelector('header span').textContent = img.alt;
  pan.replaceChildren(picture);
  dialog.showModal();
  pan.scrollTo(0, 0);
  fit();
  // an entry of its own, so the browser's Back closes the picture and stays on the page
  // going back must leave the page where it is now, not where an address ending in #get would put it
  history.scrollRestoration = 'manual';
  history.pushState({ big: true }, '');
  // the new entry only: a reload with the picture open still returns to this place
  history.scrollRestoration = 'auto';
};
for (const shot of all('button.shot')) {
  shot.disabled = false;
  shot.title = 'Enlarge';
  shot.setAttribute('aria-label', 'Enlarge: ' + shot.querySelector('img').alt);
  shot.querySelector('.exp').removeAttribute('hidden');
  shot.addEventListener('click', () => open(shot));
}
dialog.querySelector('header button').addEventListener('click', () => dialog.close());
pan.addEventListener('click', (e) => {
  if (e.target === pan) dialog.close();
});
// a mouse wheel moves a picture that only scrolls sideways; Ctrl with the wheel stays zoom
pan.addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.deltaX || pan.scrollHeight > pan.clientHeight) return;
    pan.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    e.preventDefault();
  },
  { passive: false },
);
addEventListener('resize', fit);
// on an entry made for an enlarged picture while none is open, as after Forward or a reload: leave it, so no Back press is dead
const leaveStale = () => {
  if (history.state?.big) back();
};
addEventListener('popstate', () => {
  // closing a closed dialog does nothing
  dialog.close();
  setTimeout(() => (history.scrollRestoration = 'auto'));
  leaveStale();
});
leaveStale();
dialog.addEventListener('close', () => {
  // closed by Close or Escape: drop the entry. Closed by Back: it is already gone.
  if (history.state?.big) back();
  // after a turn of the phone the button can be hidden; the phone picture beside it takes the focus
  let target = opener;
  if (!target.getClientRects().length) {
    target = target.nextElementSibling;
    target.tabIndex = -1;
  }
  target.focus({ preventScroll: true });
});
