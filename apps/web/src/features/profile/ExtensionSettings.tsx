import { Fragment, useState, type ReactNode } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { copy } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useExtension } from './useExtension';

const c = copy.extension;
const ZIP = '/job-hunt-extension.zip';

// `text` in a code box that may break before each . : / - (so a port or number is never split mid-way); with a Copy button. The pieces are hidden from assistive tech, which reads the whole text from one sr-only span. A refused or missing clipboard leaves the label as Copy.
function CopyCode({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const press = () => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <code aria-hidden="true" className="min-w-0 [overflow-wrap:anywhere] rounded-md bg-muted px-2 py-1 text-sm">{text.split(/(?=[.:/-])/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</code>
      <span className="sr-only">{text}</span>
      <Button type="button" variant="outline" size="sm" onClick={press}>{done ? c.copied : c.copyButton}</Button>
    </span>
  );
}

const CheckAgain = () => <Button type="button" variant="outline" onClick={() => window.location.reload()}>{c.checkAgain}</Button>;

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children?: ReactNode }) {
  return (
    <li className="flex gap-3 py-3">
      <span aria-hidden="true" className={cn('mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold', done && 'border-primary bg-primary text-primary-foreground')}>{done ? <Check className="size-3.5" /> : n}</span>
      <div className="grid min-w-0 flex-1 gap-2 text-sm">
        <h3 className="text-base font-semibold">{title}{done && <span className="sr-only"> (done)</span>}</h3>
        {children}
      </div>
    </li>
  );
}

const Sum = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>;
const Open = () => <div className="flex flex-wrap items-center gap-2">{c.openExtensions}<CopyCode text={c.extensionsUrl} /><span className="text-xs text-muted-foreground">{c.noLink}</span></div>;

export function ExtensionSettings() {
  const { state, update, version, connect } = useExtension();
  const origin = window.location.origin;
  // Booleans per state: which steps are ticked, and which are open.
  const installed = state === 'connect' || state === 'connected';
  const connected = state === 'connected';
  const block = state === 'desktop' ? <p>{c.desktop}</p>
    : state === 'unsupported' ? <><p>{c.unsupported}</p><CopyCode text={origin} /></>
    : state === 'no-zip' ? <><p>{c.noZip}</p><CopyCode text={c.noZipCommand} /><div><Button type="button" disabled>{c.download}</Button></div></>
    : null;
  return (
    <div>
      <h2 className="text-lg font-semibold">{c.heading}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{c.lead}</p>
      {block && <div className="grid gap-3 rounded-xl border bg-card p-4 text-sm">{block}</div>}
      {state === 'checking' && <div role="status" className="flex items-center gap-2 rounded-xl border bg-card p-4 text-sm"><LoaderCircle aria-hidden="true" className="size-4 animate-spin" />{c.checking}</div>}
      {!block && state !== 'checking' && (
        <ol className="divide-y rounded-xl border bg-card px-4">
          <Step n={1} title={c.stepDownload} done={installed}>
            {installed ? <Sum>{c.doneDownload}</Sum> : <>
              <p>{c.downloadIntro}</p>
              <div><Button asChild><a href={ZIP} download>{c.download}</a></Button></div>
            </>}
          </Step>
          <Step n={2} title={c.stepLoad} done={installed}>
            {installed ? <Sum>{c.doneLoad}</Sum> : <>
              <ol className="grid list-decimal gap-2 pl-5">
                <li><Open /></li>
                <li>{c.devMode}</li>
                <li>{c.loadUnpacked}</li>
                <li>{c.reloadStep}</li>
              </ol>
              <p className="text-xs text-muted-foreground">{c.devNotice}</p>
              <div><CheckAgain /></div>
              <p className="text-muted-foreground">{c.alreadyHave(origin)}</p>
            </>}
          </Step>
          <Step n={3} title={c.stepConnect} done={connected}>
            {connected ? <Sum>{c.doneConnect}</Sum> : state === 'connect' && <>
              <p>{c.connectIntro}</p>
              <CopyCode text={origin} />
              <div><Button type="button" onClick={connect}>{c.connectButton}</Button></div>
            </>}
          </Step>
          <Step n={4} title={c.stepReady} done={connected}>
            {connected && (update ? <>
              <p className="flex flex-wrap items-center gap-2"><span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{c.updateBadge}</span>{version === __EXT_VERSION__ ? c.updateSameVersion(version ?? '') : c.updateLine(version ?? '', __EXT_VERSION__ ?? '')}</p>
              <ol className="grid list-decimal gap-2 pl-5">
                <li>{c.updateSteps[0]}</li>
                <li><Open /></li>
                <li>{c.updateSteps[1]}</li>
                <li>{c.reloadStep}</li>
              </ol>
              <div className="flex flex-wrap gap-2"><Button asChild><a href={ZIP} download>{c.downloadNew}</a></Button><CheckAgain /></div>
            </> : <>
              <p>{c.ready(version ?? '')}</p>
              <ul className="grid list-disc gap-1 pl-5">{c.ways.map((w) => <li key={w}>{w}</li>)}</ul>
            </>)}
          </Step>
        </ol>
      )}
    </div>
  );
}
