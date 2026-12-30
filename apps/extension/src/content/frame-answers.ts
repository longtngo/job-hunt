// Which of the top frame's iframes answered the worker's one-time value (fill/frame-shown.ts). Listens from
// document_start in the capture phase, so no page listener gets the value first and repeats it from a decoy frame;
// only the first sender of a value counts.
export function installFrameAnswers(): void {
  const seen = new Map<string, MessageEventSource | null>();
  (globalThis as { jhFrames?: typeof seen }).jhFrames = seen;
  addEventListener(
    'message',
    (e) => {
      const nonce = (e.data as { jhFrame?: unknown } | null)?.jhFrame;
      if (typeof nonce !== 'string') return;
      e.stopImmediatePropagation();
      // A page's dispatchEvent can name any window as its source.
      if (!e.isTrusted || seen.has(nonce)) return;
      seen.set(nonce, e.source);
      // ponytail: a page posting its own values pushes out old ones; the worker reads its value at once.
      if (seen.size > 50) seen.delete(seen.keys().next().value!);
    },
    true,
  );
}
