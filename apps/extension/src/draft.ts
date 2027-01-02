// An essay draft that used the context folders (backlog 300), in a frame of the extension's own page: the employer's page hears no key
// of it and sees no selection. It is told what to show, and tells what the person makes of it, over one port that the panel hands it.
// It never posts to `parent`, and takes one port only.
import type { DraftInit } from './content/draft-view';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = el<HTMLTextAreaElement>('text');
let port: MessagePort | undefined;

const line = (cls: string, words: string) => Object.assign(document.createElement('span'), { className: cls, textContent: words });

function show(d: DraftInit): void {
  text.value = d.text;
  text.setAttribute('aria-label', d.label);
  // With no file to list there is nothing to unfold.
  el(d.files.length ? 'only' : 'used').remove();
  el(d.files.length ? 'sum' : 'only').textContent = d.used;
  el('list')?.append(...d.files.map((f) => {
    const li = document.createElement('li');
    li.append(line('', f.title), line('note', f.note));
    return li;
  }));
  port!.postMessage({ ready: true });
}

addEventListener('message', (e) => {
  if (port || e.source !== parent || !e.ports[0]) return;
  port = e.ports[0];
  port.onmessage = ({ data }) => {
    document.documentElement.classList.toggle('dark', data.dark === true);
    if (typeof data.text === 'string') show(data);
  };
});
text.addEventListener('input', () => port?.postMessage({ text: text.value }));
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing) return;
  e.preventDefault();
  port?.postMessage({ escape: true });
});
