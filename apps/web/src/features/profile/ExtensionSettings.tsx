import { useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Check, LoaderCircle, RotateCwIcon, TriangleAlert } from 'lucide-react';
import { toast } from '@/lib/messages';
import { copy } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DesktopPairing } from './DesktopPairing';
import { CONTROL, useKeepFocus, WARN } from './SettingRow';
import { useExtension } from './useExtension';
import { bar, chrome, CopyCode, Fold, LoadPicture, Mark, Switch, WRAPS } from './extension-parts';

const c = copy.extension;
const ZIP = '/job-hunt-extension.zip';
// Kept for this tab, so Check again (a reload: the extension only joins a page as it loads) comes back to the same step.
const STEP = 'jh-ext-step'; // '2': the download is behind them
const CHECKED = 'jh-ext-checked'; // they pressed Check again
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* private mode: the guide starts at step 1 again */ } };

const Link = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className="text-left text-primary underline underline-offset-4 max-[840px]:min-h-11 [@media(height<480px)]:min-h-11">{children}</button>
);

const Box = ({ children, title, id }: { children?: ReactNode; title: ReactNode; id?: string }) => (
  <section data-mark className="grid grid-cols-[minmax(0,1fr)] justify-items-start gap-2.5 rounded-lg border p-5 wrap-anywhere">
    <h3 id={id} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold outline-none">{title}</h3>
    {children}
  </section>
);

const num = 'flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold';
/** A step of the four: done (one line), the open one, or one still to come. */
function Step({ n, title, done, open, at, children }: { n: number; title: string; done: boolean; open: boolean; /** The one the person is at. */ at: boolean; children?: ReactNode }) {
  return (
    <li data-mark aria-current={at ? 'step' : undefined} className="flex gap-4 border-t py-4 max-[840px]:gap-3">
      <span aria-hidden="true" className={cn(num, open ? 'bg-primary text-primary-foreground' : done ? 'text-hi' : 'bg-muted text-muted-foreground')}>{done && !open ? <Check className="size-4" /> : n}</span>
      <div className="grid min-w-0 flex-1 justify-items-start gap-2">
        <h3 id={`ext-s${n}`} tabIndex={-1} className={cn('text-base font-semibold outline-none', !done && !open && 'text-muted-foreground')}>{title}{done && !open && <span className="sr-only"> (done)</span>}</h3>
        {children}
      </div>
    </li>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>;
const Open = () => <><div className="flex flex-wrap items-center gap-2">{c.openExtensions}<CopyCode text={c.extensionsUrl} /></div><p className="text-muted-foreground">{c.noLink}</p></>;

const ReloadPicture = () => (
  <div role="img" aria-label="Chrome's extensions page. The Job hunt card has a round arrow at its bottom right: that is the reload button." className={chrome}>
    <div aria-hidden="true" className={cn(bar, 'border-b bg-muted')}><b>Extensions</b><span className="flex-1" /><span>Developer mode</span><Switch /></div>
    <div aria-hidden="true" className={cn(bar, 'py-3')}>
      <img src="/icon.svg" alt="" width={24} height={24} />
      <b className="min-w-0 flex-1">Job hunt</b>
      <span className="flex size-8 items-center justify-center rounded-full border-2 border-primary text-primary"><RotateCwIcon className="size-4" /></span><Mark n={3} /><Switch />
    </div>
  </div>
);

export function ExtensionSettings() {
  const { state, update, version, connect } = useExtension();
  const keep = useKeepFocus();
  const origin = window.location.origin;
  const [step, setStep] = useState<1 | 2>(() => (read(STEP) === '2' ? 2 : 1));
  const [seen, setLook] = useState<{ n: 1 | 2; connected: boolean } | null>(null); // a finished step opened again
  const [fetched, setFetched] = useState(false); // the update's zip was asked for: Check again is the next thing
  if (state === 'desktop') return <DesktopPairing />; // after every hook: the state changes once health answers
  const installed = state === 'connect' || state === 'connected';
  const connected = state === 'connected';
  const guide = installed || state === 'not-installed';
  // Opened before the extension connected is not kept open over the news that it has.
  const look = seen && seen.connected === connected ? seen.n : null;
  // The step the person is at. A finished one shown again opens beside it, with its button and address still there.
  const current: number = connected ? look ?? 4 : installed ? 3 : step;
  const shows = (n: number) => current === n || look === n;
  const missing = state === 'not-installed' && read(CHECKED) === '1';
  if (installed) { write(STEP, null); write(CHECKED, null); }

  /** Opens step 1 or 2, focus on its heading. */
  const go = (n: 1 | 2) => {
    flushSync(() => { if (installed) setLook({ n, connected }); else { setStep(n); setLook(null); write(STEP, n === 2 ? '2' : null); } });
    document.getElementById(`ext-s${n}`)?.focus();
  };
  // A frame later: the link must still be there when the browser follows it.
  const download = () => setTimeout(() => { toast('Downloading job-hunt-extension.zip. Next: load it in Chrome.'); go(2); });
  const again = () => { write(CHECKED, '1'); window.location.reload(); };

  const ready = connected && !look;
  return (
    <div ref={keep.ref} className="grid grid-cols-[minmax(0,1fr)] gap-4 text-sm wrap-anywhere">
      <p className="text-muted-foreground">{c.lead}</p>
      {state === 'unsupported' && <Box title="Open this on a computer"><p>{c.unsupported}</p><CopyCode text={origin} /></Box>}
      {state === 'no-zip' && <Box title="No download in this build"><p>{c.noZip}</p><CopyCode text={c.noZipCommand} /><Button type="button" className={WRAPS} disabled>{c.download}</Button></Box>}
      {state === 'checking' && <div role="status" className="flex items-center gap-2 rounded-lg border p-5"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />{c.checking}</div>}
      {ready && !update && (
        <Box title={<><Check aria-hidden className="size-4 text-hi" />Installed and connected</>}>
          <Note>{c.ready(version ?? '')}</Note>
          <h4 className="mt-2 font-semibold">Three ways to send a job</h4>
          <ul className="grid list-disc gap-1 pl-5">{c.ways.map((w) => <li key={w}>{w}</li>)}</ul>
          <Link onClick={() => go(1)}>Show the install steps</Link>
        </Box>
      )}
      {ready && update && (
        <Box title={c.updateBadge}>
          <Note><span>{version === __EXT_VERSION__ ? c.updateSameVersion(version ?? '') : c.updateLine(version ?? '', __EXT_VERSION__ ?? '')}</span> The old one keeps working until you change it.</Note>
          <ol className="grid list-decimal gap-3 pl-5">
            <li><p>{c.updateSteps[0]}</p><Button asChild variant={fetched ? 'outline' : 'default'} className={cn(WRAPS, 'mt-2')}><a href={ZIP} download onClick={() => { setFetched(true); toast('Downloading job-hunt-extension.zip'); }}>{c.downloadNew}</a></Button></li>
            <li className="[&>div]:inline-flex"><Open /></li>
            <li><p>{c.updateSteps[1]}</p><ReloadPicture /></li>
            <li><p>{c.reloadStep}</p><Button type="button" variant={fetched ? 'default' : 'outline'} className={cn(CONTROL, 'mt-2')} onClick={again}>{c.checkAgain}</Button></li>
          </ol>
        </Box>
      )}
      {guide && !ready && (
        <div>
          <p className="mb-3 text-muted-foreground">Step {current} of 4</p>
          <ol aria-label="Install steps">
            <Step n={1} title={c.stepDownload} done={installed || current > 1} open={shows(1)} at={current === 1}>
              {shows(1) ? <>
                <p>{c.downloadIntro}</p>
                <Button asChild className={WRAPS}><a href={ZIP} download onClick={download}>{c.download}</a></Button>
                <p className="text-muted-foreground">Already downloaded it? <Link onClick={() => go(2)}>Go to step 2</Link></p>
              </> : <Note>{installed ? c.doneDownload : 'Unzip it and keep the folder.'} <Link onClick={() => go(1)}>Show again</Link></Note>}
            </Step>
            <Step n={2} title={c.stepLoad} done={installed} open={shows(2)} at={current === 2}>
              {shows(2) ? <>
                {missing && <p role="alert" className={cn(WARN, 'flex gap-2')}><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span><b>Not found yet.</b> Check that Job hunt is listed on Chrome's extensions page and switched on. If Chrome said the manifest is missing, pick the folder inside the one you chose. A different App address looks the same as not installed: check it in the extension's settings.</span></p>}
                <ol className="grid w-full list-decimal gap-3 pl-5">
                  <li className="[&>div]:inline-flex"><Open /></li>
                  <li>{c.devMode}</li>
                  <li>{c.loadUnpacked}<p className="mt-2">Check that App address there reads this:</p><div className="mt-1"><CopyCode text={origin} /></div><LoadPicture /></li>
                  <li><p>{c.reloadStep}</p><Button type="button" className={cn(CONTROL, 'mt-2')} onClick={again}>{c.checkAgain}</Button></li>
                </ol>
                <Fold open={missing} title="Something looks different?">
                  <ul className="grid list-disc gap-2 py-2 pl-6 wrap-anywhere">
                    <li>{c.alreadyHave(origin)}<div className="mt-1"><CopyCode text={origin} /></div></li>
                    <li>{c.devNotice}</li>
                    <li>The folder is empty or missing. <Link onClick={() => go(1)}>Download it again</Link></li>
                  </ul>
                </Fold>
              </> : installed && <Note>{c.doneLoad}</Note>}
            </Step>
            <Step n={3} title={c.stepConnect} done={connected} open={current === 3} at={current === 3}>
              {current === 3 ? <>
                <p>{c.connectIntro}</p>
                <CopyCode text={origin} />
                <Button type="button" className={CONTROL} onClick={connect}>{c.connectButton}</Button>
              </> : <Note>{connected ? c.doneConnect : 'Already done if you pressed Test.'}</Note>}
            </Step>
            <Step n={4} title={c.stepReady} done={connected} open={false} at={false}>
              <Note>Then send jobs by dragging a link, pressing a plus or right-clicking.</Note>
              {connected && <Link onClick={() => { flushSync(() => setLook(null)); keep.box.current?.querySelector<HTMLElement>('h3')?.focus(); }}>Hide the install steps</Link>}
            </Step>
          </ol>
        </div>
      )}
    </div>
  );
}
