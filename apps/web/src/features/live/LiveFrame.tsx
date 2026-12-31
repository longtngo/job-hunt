import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft, ExternalLink, RotateCw } from 'lucide-react';
import { onlineManager } from '@tanstack/react-query';
import { ViewKey, type ViewInput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { api } from '@/api/client';
import { toast } from '@/lib/messages';
import { cn } from '@/lib/utils';

const W = 1366; // the view page's pixels (the API's viewport)
const H = 900;
const lim = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ICON = 'size-9 max-[840px]:size-11 [@media(height<480px)]:size-11';
/** A link out of the app: http(s) only, never `javascript:`, `data:` or an address that does not parse. */
const webUrl = (s: string | null | undefined) => {
  const u = s && URL.canParse(s) ? new URL(s) : null;
  return u && (u.protocol === 'http:' || u.protocol === 'https:') ? u : null;
};

/**
 * One server-side Chrome page as a JPEG; clicks, wheel, keys, text and paste go back as ViewInput to `inputPath`, one
 * request at a time so typed text keeps its order, and only while `enabled`. A transparent textarea over the frame takes
 * the input, so on a phone a tap opens the keyboard. No jpeg shows `placeholder` instead.
 * `toolbar.onReload` takes the place of the reload sent to the page, and `reloadEnabled` of `enabled` for it; `openUrl` is the
 * page to open in your browser, and the address shown while there is no jpeg. `old` marks the jpeg as a past picture: grey,
 * tagged with these words, and no input.
 */
export function LiveFrame(p: {
  jpeg: string | null; path: string; host: string; imgAlt: string; inputLabel: string; inputPath: string; enabled: boolean;
  you?: boolean; old?: string; placeholder?: React.ReactNode;
  toolbar?: { backLabel?: string; reloadLabel: string; reloadEnabled?: boolean; onReload?: () => void; openUrl?: string | null };
}) {
  const open = webUrl(p.toolbar?.openUrl);
  const queue = useRef(Promise.resolve());
  const out = useRef(0);
  const send = (e: ViewInput) => {
    // With no connection, nothing waits behind a request still out: it would reach the page later.
    if (!p.enabled || (out.current > 0 && !onlineManager.isOnline())) return;
    out.current++;
    queue.current = queue.current.then(() => api<void>('POST', p.inputPath, e)).catch(() => undefined).finally(() => { out.current--; });
  };
  // Array.from keeps surrogate pairs whole; 1000 code points are at most 2000 UTF-16 units, the API's limit.
  const sendText = (s: string) => { const cs = Array.from(s); for (let i = 0; i < cs.length; i += 1000) send({ type: 'text', text: cs.slice(i, i + 1000).join('') }); };
  const at = (e: { currentTarget: Element; clientX: number; clientY: number }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: lim(((e.clientX - r.left) * W) / r.width, 0, W), y: lim(((e.clientY - r.top) * H) / r.height, 0, H) };
  };
  // React's onWheel is passive and cannot preventDefault, so the wheel is a native non-passive listener (re-bound each render so `send` sees the current `enabled`).
  // In the layout effect: a wheel in the moment before a passive effect runs would still meet the old one, and be lost.
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = area.current;
    if (!t) return;
    const onWheel = (e: WheelEvent) => {
      if (!p.enabled) return;
      e.preventDefault();
      send({ type: 'wheel', ...at({ currentTarget: t, clientX: e.clientX, clientY: e.clientY }), dx: lim(e.deltaX, -10_000, 10_000), dy: lim(e.deltaY, -10_000, 10_000) });
    };
    t.addEventListener('wheel', onWheel, { passive: false });
    return () => t.removeEventListener('wheel', onWheel);
  });
  const flush = (t: HTMLTextAreaElement) => { if (t.value) sendText(t.value); t.value = ''; };

  return (
    <div className={cn('overflow-hidden rounded-lg border', p.you && 'ring-2 ring-blue-500')}>
      <div className="flex items-center gap-1 bg-muted px-2 py-1 text-xs text-muted-foreground">
        {p.toolbar && (
          <>
            {p.toolbar.backLabel && <Button variant="ghost" size="icon" className={ICON} aria-label={p.toolbar.backLabel} title={p.toolbar.backLabel} disabled={!p.enabled} onClick={() => send({ type: 'back' })}><ArrowLeft /></Button>}
            <Button variant="ghost" size="icon" className={ICON} aria-label={p.toolbar.reloadLabel} title={p.toolbar.reloadLabel} disabled={!(p.toolbar.reloadEnabled ?? p.enabled)} onClick={p.toolbar.onReload ?? (() => send({ type: 'reload' }))}><RotateCw /></Button>
          </>
        )}
        <span className="min-w-0 flex-1 truncate rounded-full bg-background px-3 py-1">{p.jpeg ? `${p.host}${p.path}` || '\u00A0' : open ? `${open.host}${open.pathname}${open.search}` : '\u00A0'}</span>
        {open && (
          <Button asChild variant="ghost" size="icon" className={ICON}>
            <a href={open.href} target="_blank" rel="noopener noreferrer" aria-label="Open in your browser (its form starts empty)" title="Open in your browser (its form starts empty)"
              onClick={() => toast(`Opened ${open.host} in your browser. Its form starts empty there.`)}><ExternalLink /></a>
          </Button>
        )}
      </div>
      <div className="relative aspect-[1366/900] w-full bg-muted/50">
        {p.jpeg ? (
          <>
            <img src={`data:image/jpeg;base64,${p.jpeg}`} alt={p.imgAlt} className={cn('absolute inset-0 size-full', p.old && 'opacity-55 grayscale')} draggable={false} />
            {/* ponytail: wheel only, no touch-drag scrolling and no coalescing of wheel bursts; add them if phones need to scroll. */}
            {p.old ? <div className="absolute bottom-2 left-2 rounded-md bg-foreground px-2 py-1 text-xs font-semibold text-background">{p.old}</div> : (
              <textarea
                ref={area}
                aria-label={p.inputLabel}
                className="absolute inset-0 size-full cursor-default resize-none bg-transparent text-base text-transparent caret-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
                onClick={(e) => { e.currentTarget.focus(); send({ type: 'click', ...at(e), clickCount: e.detail >= 2 ? 2 : 1 }); }}
                // Plain keys only: Shift+Tab still moves focus out, and the page never gets a modifier.
                onKeyDown={(e) => { const key = ViewKey.safeParse(e.key); if (key.success && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); send({ type: 'key', key: key.data }); } }}
                onChange={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) flush(e.currentTarget); }}
                onCompositionEnd={(e) => flush(e.currentTarget)}
                onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData('text'); if (t) sendText(t); }}
              />
            )}
          </>
        ) : p.placeholder}
      </div>
    </div>
  );
}
