import { usePatchProfile } from '@/api/hooks';
import { applyCopy, type ApplyReviewAt, type ApplyStop, type ProfileData } from '@jh/shared';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useChoice } from './ProfilePage';
import { BOX, CONTROL, Section, SELECT, SettingRow, Toggle } from './SettingRow';

const STOP: [ApplyStop, string][] = [['unsure', 'When unsure, or you answered something (default)'], ['always', 'Always'], ['never', 'Never']];

const RANK: Record<ApplyStop, number> = { never: 0, unsure: 1, always: 2 };

/** "Apply for me": the two choices act at once, with Undo where they loosen; the minutes wait for the page's Save (`ApplicationDetails` holds them). */
export function ApplySettings({ p, keep, keepError, busy, onKeep, onKeyDown }: { p: ProfileData; keep: string; keepError?: string; busy: boolean; onKeep: (e: React.ChangeEvent<HTMLInputElement>) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const put = usePatchProfile();
  // Stopping more has no Undo: a press meant for another Undo must not loosen it again.
  const stop = useChoice<ApplyStop>('apply-stop', 'Stop so you can check', (applyStop, over) => put.mutateAsync({ applyStop, ...(over && { expect: { applyStop: over } }) }).then((was) => was.applyStop!), (next) => RANK[next] > RANK[stopShown]);
  const pages = useChoice<ApplyReviewAt>('apply-pages', 'Stop on every page', (applyReviewAt, over) => put.mutateAsync({ applyReviewAt, ...(over && { expect: { applyReviewAt: over } }) }).then((was) => was.applyReviewAt!), (next) => next === 'page');
  // While a save is out, the choice being saved; a refused one goes back by itself.
  const stopShown = (put.isPending && put.variables.applyStop) || p.applyStop;
  const pagesShown = (put.isPending && put.variables.applyReviewAt) || p.applyReviewAt;
  return (
    <Section title="Apply for me">
      <SettingRow id="apply-stop" width="w-88 max-[839px]:w-full" label="Stop so you can check" hint={applyCopy.settings[stopShown]} error={stop.error}>
        <select id="apply-stop" value={stopShown} aria-describedby={stop.error ? 'apply-stop-h apply-stop-m' : 'apply-stop-h'} className={SELECT} onChange={(e) => stop.change(e.target.value as ApplyStop)}>
          {STOP.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </SettingRow>
      {stopShown === 'never' && <div className="my-2 rounded-lg bg-mid-soft px-3.5 py-2.5 text-sm text-mid">Applications will be sent without you seeing them first. A wrong answer cannot be taken back.</div>}
      <SettingRow id="apply-pages" label="Stop on every page" hint="Some sites send each page as you go, so earlier pages may reach the employer before you check. When off, it stops once, before it sends." error={pages.error} width="w-auto">
        <Toggle id="apply-pages" on={pagesShown === 'page'} label="Stop on every page" describedBy={pages.error ? 'apply-pages-h apply-pages-m' : 'apply-pages-h'} disabled={put.isPending} onFlip={() => pages.change(pagesShown === 'page' ? 'end' : 'page')} />
      </SettingRow>
      <div onKeyDown={onKeyDown}>
        <SettingRow id="keep-open" label="Keep a stopped form open for, in minutes" hint="1 to 120. Each click or key in the form starts it again. When it runs out the tab closes and the application is not submitted." error={keepError} width="w-28">
          <Input id="keep-open" type="number" min={1} max={120} readOnly={busy} className={cn('w-full bg-card text-right', CONTROL, BOX)} aria-invalid={keepError ? true : undefined} aria-describedby={keepError ? 'keep-open-h keep-open-m' : 'keep-open-h'} value={keep} onChange={onKeep} />
        </SettingRow>
      </div>
    </Section>
  );
}
