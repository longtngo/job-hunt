// The open draft (backlog 300). Its text and its files' names are in a frame of the extension's own page (draft.html): a box in
// our closed root would hand the page every key and selection. The frame hears only over a port made here. The grip sizes the panel.
import type { FileRef } from '@jh/shared';
import { TEXTS } from '../texts';

export type Drafted = { value: string; files: FileRef[] };
/** What draft.ts is sent over the port. */
export type DraftInit = { text: string; label: string; used: string; files: { title: string; note: string }[]; dark: boolean };

/** A frame that has said nothing by now is not going to: the person is told, and not left with an empty box. */
export const FRAME_MS = 4_000;
const MIN = { w: 312, h: 440 };
const USUAL = { w: 400, h: 500 };
const STEP = 24;

export const DRAFT_CSS = `
.jh-bar.jh-wide{left:8px;right:auto;top:auto;bottom:12px;margin:0;overflow:hidden;max-width:calc(100% - 16px)}
.jh-wide>*{flex:none}
.jh-wide>.jh-frame{flex:1;min-height:0;width:100%;border:0}
.jh-wide>.jh-head{padding-right:28px}
.jh-grip{position:absolute;right:0;top:0;z-index:2;width:28px;height:28px;padding:0;border:0;background:none;cursor:nesw-resize;touch-action:none;border-radius:0 10px 0 6px}
.jh-grip::before{content:"";position:absolute;right:6px;top:6px;width:10px;height:10px;border:solid #5f6d73;border-width:2px 2px 0 0;border-radius:0 3px 0 0}
.jh-grip:focus-visible{outline:2px solid #2f6b5e;outline-offset:-2px}
`;

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function draftFrame(
  frame: HTMLIFrameElement,
  { text, files }: { text: string; files: FileRef[] },
  on: { ready: () => void; failed: () => void; edit: (text: string) => void; escape: () => void },
): void {
  frame.title = TEXTS.draftLabel;
  frame.src = chrome.runtime.getURL('draft.html');
  const late = setTimeout(on.failed, FRAME_MS);
  frame.addEventListener('load', () => {
    const { port1, port2 } = new MessageChannel();
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => port1.postMessage({ dark: dark.matches });
    port1.onmessage = ({ data }) => {
      // Gone with the panel: a late word of it is nobody's.
      if (!frame.isConnected) return;
      if (data.ready) {
        clearTimeout(late);
        on.ready();
      } else if (typeof data.text === 'string') on.edit(data.text);
      else if (data.escape) on.escape();
    };
    dark.addEventListener('change', theme);
    const init: DraftInit = {
      text, label: TEXTS.draftLabel, used: TEXTS.usedFiles(files.length), dark: dark.matches,
      files: files.map((f) => ({ title: f.title, note: [f.folder, f.day && day(f.day)].filter(Boolean).join(', ') })),
    };
    // Only to our own page: whatever else stood in the frame would not be handed the port. Its document is at the extension's
    // lasting origin, though the address it was asked for by is one of the session's (use_dynamic_url).
    frame.contentWindow!.postMessage({ jhDraft: true }, `chrome-extension://${chrome.runtime.id}`, [port2]);
    port1.postMessage(init);
  }, { once: true });
}

let size = USUAL;
let stored = false;
const fit = (w: number, h: number) => ({ w: Math.max(MIN.w, Math.min(w, innerWidth - 16)), h: Math.max(MIN.h, Math.min(h, innerHeight - 24)) });

/** The panel at the person's size while a draft is open, never past the window; else as its sheet has it. */
export function sizeBar(bar: HTMLElement, open: boolean): void {
  if (open && !stored) {
    stored = true;
    chrome.storage.local.get('draftSize').then((v) => {
      const s = v['draftSize'] as { w?: unknown; h?: unknown } | undefined;
      if (typeof s?.w !== 'number' || typeof s.h !== 'number') return;
      size = { w: s.w, h: s.h };
      if (bar.classList.contains('jh-wide')) sizeBar(bar, true);
    }, () => undefined);
  }
  bar.classList.toggle('jh-wide', open);
  bar.style.width = open ? `min(${size.w}px, calc(100% - 16px))` : '';
  bar.style.height = open ? `min(${size.h}px, calc(100% - 24px))` : '';
}

/** Dragged, walked by the arrows, and back to the usual size by a double click. */
export function grip(el: HTMLElement, bar: () => HTMLElement): void {
  const to = (w: number, h: number) => {
    size = fit(w, h);
    sizeBar(bar(), true);
  };
  const keep = () => void chrome.storage.local.set({ draftSize: size });
  el.addEventListener('pointerdown', (down: PointerEvent) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const from = bar().getBoundingClientRect();
    // The frame is another page: the drag would end where the pointer crosses into it.
    el.setPointerCapture(down.pointerId);
    const move = (e: PointerEvent) => to(from.width + e.clientX - down.clientX, from.height + down.clientY - e.clientY);
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', () => {
      el.removeEventListener('pointermove', move);
      keep();
    }, { once: true });
  });
  el.addEventListener('keydown', (e: KeyboardEvent) => {
    const by = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!by) return;
    e.preventDefault();
    const now = bar().getBoundingClientRect();
    to(now.width + by[0] * STEP, now.height + by[1] * STEP);
    keep();
  });
  el.addEventListener('dblclick', () => {
    size = USUAL;
    sizeBar(bar(), true);
    keep();
  });
}
