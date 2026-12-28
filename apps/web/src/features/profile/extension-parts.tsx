import { Fragment, type ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { copy } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useCopy } from '@/lib/use-copy';
import { cn } from '@/lib/utils';
import { CONTROL } from './SettingRow';

/** What the two extension screens share: the web guide (ExtensionSettings) and the desktop app's pairing screen (DesktopPairing). */
const c = copy.extension;

/** A fold with a chevron. With `onToggle` it is controlled: its own press flips it (Enter and Space click too), since the toggle event also fires for changes the app made. */
export const Fold = ({ title, open, onToggle, className, children }: { title: string; open?: boolean; onToggle?: () => void; /** Added to the summary. */ className?: string; children: ReactNode }) => (
  <details open={open} className="group w-full border-t pt-1">
    <summary onClick={onToggle && ((e) => { e.preventDefault(); onToggle(); })} className={cn('flex min-h-9 cursor-pointer list-none items-center gap-2 compact:min-h-11 [&::-webkit-details-marker]:hidden', className)}><ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />{title}</summary>
    {children}
  </details>
);

// `text` in a code box that may break before each . : / - (so a port or number is never split mid-way); with a Copy button. The pieces are hidden from assistive tech, which reads the whole text from one sr-only span. A refused or missing clipboard leaves the label as Copy.
export function CopyCode({ text, ms }: { text: string; /** How long the button says Copied. */ ms?: number }) {
  const { state, copy } = useCopy(ms);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <code aria-hidden="true" className="min-w-0 [overflow-wrap:anywhere] rounded-md border bg-muted px-2 py-1">{text.split(/(?=[.:/-])/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</code>
      <span className="sr-only">{text}</span>
      <Button type="button" variant="outline" className={CONTROL} onClick={() => void copy(text)}>{state === 'copied' ? c.copied : c.copyButton}</Button>
    </span>
  );
}

/** A download that wraps at large text, and keeps the phone's 44 px. */
export const WRAPS = cn(CONTROL, 'h-auto! min-h-9 max-w-full whitespace-normal compact:min-h-11');

export const chrome = 'mt-2 max-w-lg overflow-hidden rounded-lg border border-input text-[0.8125rem]';
export const bar = 'flex flex-wrap items-center gap-2 px-3 py-2';
export const Mark = ({ n }: { n: number }) => <em className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground not-italic">{n}</em>;
export const Switch = () => <i className="relative h-4 w-8 shrink-0 rounded-full bg-primary after:absolute after:top-0.5 after:right-0.5 after:size-3 after:rounded-full after:bg-white" />;
const Pill = ({ on, children }: { on?: boolean; children: ReactNode }) => <span className={cn('rounded-full border px-3 py-1', on ? 'border-primary font-semibold text-primary' : 'text-muted-foreground')}>{children}</span>;

/** A drawing of Chrome's extensions page: where Developer mode and Load unpacked are. */
export const LoadPicture = ({ marks = true }: { /** The numbers that tie it to the web guide's steps. */ marks?: boolean }) => (
  <div role="img" aria-label="Chrome's extensions page. Developer mode is the switch at the top right. Load unpacked is the first button at the top left." className={chrome}>
    <div aria-hidden="true" className={cn(bar, 'border-b bg-muted')}><b>Extensions</b><span className="flex-1" /><span>Developer mode</span><Switch />{marks && <Mark n={2} />}</div>
    <div aria-hidden="true" className={bar}><Pill on>Load unpacked</Pill>{marks && <Mark n={3} />}<Pill>Pack extension</Pill><Pill>Update</Pill></div>
  </div>
);
