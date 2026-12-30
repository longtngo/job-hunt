// Runs in the top frame through executeScript, so it is self-contained: it closes over nothing in this module.
// Whether the person can see the iframe element that answered `nonce` (design I3, I4): not faded, nothing masking,
// clipping or blending it on the way up, only moved or sized, scaled 0.5 to 3, at least 200x100 of its own pixels of
// content showing, and on top there. What is cut off is the browser's own answer (IntersectionObserver).
// content/frame-answers.ts holds who answered.
export async function frameShown(nonce: string): Promise<boolean> {
  const seen = (globalThis as { jhFrames?: Map<string, unknown> }).jhFrames;
  if (!seen) return false;
  // The frame's message is on its way. ponytail: 1 s covers a busy page; a slower one reads as not seen.
  for (let i = 0; i < 40 && !seen.has(nonce); i++) await new Promise((r) => setTimeout(r, 25));
  const source = seen.get(nonce);
  const el = source ? [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === source) : undefined;
  if (!el) return false;
  const up: Element[] = [];
  // The browser's own getter: a form answers `parentElement` with its field of that name.
  const parentOf = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')!.get!;
  for (let e: Element | null = el; e; e = parentOf.call(e) as Element | null) up.push(e);
  let opacity = 1;
  for (const e of up) {
    const s = getComputedStyle(e);
    opacity *= Number(s.opacity);
    if (s.maskImage !== 'none' || s.getPropertyValue('-webkit-mask-box-image-source') !== 'none' || s.clipPath !== 'none' || s.clip !== 'auto' || s.mixBlendMode !== 'normal' || s.filter !== 'none') return false;
    // Only moved or sized: turned, slanted, mirrored or in 3D, its box says nothing about what shows.
    const m = s.transform === 'none' ? [1, 0, 0, 1] : /^matrix\((.*)\)$/.exec(s.transform)?.[1].split(',').map(Number);
    if (!m || !(m[0] > 0 && m[3] > 0 && m[1] === 0 && m[2] === 0) || !['none', '0deg'].includes(s.rotate) || s.scale.includes('-') || s.offsetPath !== 'none') return false;
    // Inside an SVG, whose own transforms are not in the computed style.
    if (e.namespaceURI === 'http://www.w3.org/2000/svg') return false;
    // Slotted into a shadow tree, whose styles are not on this chain.
    if (e !== el && chrome.dom.openOrClosedShadowRoot(e as HTMLElement)) return false;
  }
  // Drawn that small and blown up again by a scale, nothing of it can be read.
  if (!((el as Element & { currentCSSZoom: number }).currentCSSZoom >= 0.5)) return false;
  if (!(opacity > 0.1) || getComputedStyle(el).visibility !== 'visible') return false;
  // A long form starts below the fold: brought to the middle, looked at, and put back.
  // ponytail: the answer comes after a frame is drawn, so the page is painted scrolled once.
  const was = up.map((e) => [e, e.scrollLeft, e.scrollTop] as const);
  try {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // A tab that draws nothing never answers, and the worker's limit on this injection would leave the page scrolled.
    const seenPart = await new Promise<IntersectionObserverEntry | undefined>((done) => {
      const finish = (entry?: IntersectionObserverEntry) => {
        clearTimeout(timer);
        observer.disconnect();
        done(entry);
      };
      const observer = new IntersectionObserver(([entry]) => finish(entry));
      const timer = setTimeout(finish, 1_000);
      observer.observe(el);
    });
    if (!seenPart) return false;
    const r = seenPart.boundingClientRect;
    const v = seenPart.intersectionRect;
    // The rects are on screen, after transforms; the layout size, border and padding are the iframe's own pixels.
    const { offsetWidth, offsetHeight } = el;
    const sx = r.width / offsetWidth;
    const sy = r.height / offsetHeight;
    if (!(sx >= 0.5 && sx <= 3 && sy >= 0.5 && sy <= 3)) return false;
    // Its own border and padding are not the form.
    const s = getComputedStyle(el);
    const edge = (side: 'Left' | 'Top' | 'Right' | 'Bottom') => parseFloat(s[`border${side}Width`]) + parseFloat(s[`padding${side}`]);
    const left = Math.max(v.left, r.left + edge('Left') * sx);
    const top = Math.max(v.top, r.top + edge('Top') * sy);
    const right = Math.min(v.right, r.right - edge('Right') * sx);
    const bottom = Math.min(v.bottom, r.bottom - edge('Bottom') * sy);
    // ponytail: one point, so a cover that leaves the middle free, or lets presses through (pointer-events: none), is not seen.
    const shows = (right - left) / sx >= 200 && (bottom - top) / sy >= 100 && document.elementFromPoint((left + right) / 2, (top + bottom) / 2) === el;
    // For the bar (content/fill-bar.ts): which iframe the frame's places are measured in. Never told to the page.
    if (shows) (globalThis as { jhFrameEl?: Element }).jhFrameEl = el;
    return shows;
  } finally {
    for (const [e, x, y] of was) e.scrollTo({ left: x, top: y, behavior: 'instant' });
  }
}
