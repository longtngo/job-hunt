import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { toast } from '@/lib/messages';
import { ApplyDetails, type ProfileData } from '@jh/shared';
import { Input } from '@/components/ui/input';
import { inputRefused } from '@/api/client';
import { useLostSave, usePatchProfile, type ProfilePatch } from '@/api/hooks';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { cn } from '@/lib/utils';
import { useUnsaved } from './leave';
import { useChoice } from './ProfilePage';
import { BOX, CONTROL, enterSaves, SaveBar, Section, SELECT, SettingRow, Toggle, toTitle } from './SettingRow';

type Text = 'fullName' | 'email' | 'phone' | 'city' | 'linkedin' | 'website' | 'earliestStart';
type Sel = 'authorizedUs' | 'sponsorship' | 'employment' | 'gender' | 'race' | 'veteran' | 'disability' | 'hispanic' | 'pronouns' | 'orientation' | 'transgender';
type Field = [key: Text | Sel, label: string, placeholder?: string];
const DETAILS: Field[] = [['fullName', 'Full name'], ['email', 'Email'], ['phone', 'Phone'], ['city', 'City'], ['authorizedUs', 'Authorized to work in the US'], ['sponsorship', 'Needs visa sponsorship'],
  ['employment', 'Employment status'], ['linkedin', 'LinkedIn URL'], ['website', 'Website or GitHub', 'optional'], ['earliestStart', 'Earliest start']];
const VOLUNTARY: Field[] = [['gender', 'Gender'], ['race', 'Race / ethnicity'], ['veteran', 'Veteran status'], ['disability', 'Disability status'],
  ['hispanic', 'Hispanic or Latino'], ['pronouns', 'Pronouns'], ['orientation', 'Sexual orientation'], ['transgender', 'Transgender']];
const KEYS = [...DETAILS, ...VOLUNTARY].map(([k]) => k);
const isSel = (k: Text | Sel): k is Sel => 'options' in ApplyDetails.shape[k].unwrap();
const KEY = 'settings:apply';
/** The stored values that decline: each reads "Decline to answer" and comes last in its list. */
const DECLINE = new Set(['Decline to self-identify', 'I do not wish to answer', 'Decline to answer']);
/** A voluntary answer is long: below 480 px its list takes the line under its name. */
const STACK = { text: 'max-[480px]:basis-full', width: 'w-70 max-[840px]:w-44 max-[480px]:w-full' };
const SWITCH = 'Fill these questions for me';
const SWITCH_HINT = { on: 'Fills them in Fill the form.', off: 'Off: only gender, race, veteran and disability fill.' };
/** The server's refusal of a field, in plain words. */
const plain = (label: string, message: string) => {
  const most = message.match(/<=(\d+) characters/)?.[1];
  return most ? `${label}: at most ${most} characters.` : `${label}: that value was not accepted.`;
};

/** Application answers: what Fill the form puts in application forms, then `children` (the saved answers). One Save for every typed
 * field of the page; only what was changed is sent. */
export function ApplicationDetails({ p, children }: { p: ProfileData; children?: React.ReactNode }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const drafts = useDrafts<object>();
  // The switch saves by itself, so it is no part of the draft below. Its own hook: `put.error` stays the Save bar's.
  const swPut = usePatchProfile();
  const fill = useChoice<boolean>('apply-fillSelfId', SWITCH, (fillSelfId, over) => swPut.mutateAsync({ apply: { fillSelfId }, ...(over !== undefined && { expect: { apply: { fillSelfId: over } } }) }).then((was) => was.apply?.fillSelfId ?? false),
    (next) => next === false, "Couldn't save the switch. Try again.");
  const on = swPut.isPending ? swPut.variables.apply!.fillSelfId! : p.apply.fillSelfId === true;
  const saved = Object.fromEntries(KEYS.map((k) => [k, p.apply[k] ?? ''])) as Record<Text | Sel, string>;
  const { value: f, set, clear, dirty } = useDraft(KEY, saved);
  const last = useRef<Element>(null); // the field last typed in: focus stays in its part once the Save bar goes
  const flow = useSave(KEY, () => { clear(); toTitle(last.current); });
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    fill.clear();
    const mine = Object.keys(drafts.get(KEY) ?? {});
    const apply: Record<string, unknown> = Object.fromEntries(KEYS.filter((k) => mine.includes(k)).map((k) => [k, f[k].trim() || null]));
    const s = track('apply-save', "Couldn't save your application answers. Nothing was changed.");
    flow.save(() => put.mutateAsync({ apply: apply as ProfilePatch['apply'] }), () => { flushSync(clear); toTitle(last.current); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); flushSync(clear); toTitle(last.current); };
  useUnsaved(dirty, { name: 'Application answers', busy: flow.busy, save, discard });
  const refused = inputRefused(put.error) ? put.error.message : '';
  const named = KEYS.find((k) => refused.startsWith(`apply.${k}: `)); // the field a 400 names; any other error, or a name this form lacks, marks none
  const edit = (k: keyof typeof saved) => (e: { target: Element & { value: string } }) => { if (flow.busy) return; last.current = e.target; if (k === named) put.reset(); set(k, e.target.value); };
  const onKeyDown = enterSaves(dirty, save);
  const row = ([k, label, placeholder]: Field) => {
    const bad = named === k ? plain(label, refused) : undefined;
    const flags = { id: `apply-${k}`, value: f[k], onChange: edit(k), 'aria-invalid': bad ? true : undefined, 'aria-describedby': bad ? `apply-${k}-m` : undefined };
    const voluntary = VOLUNTARY.some(([v]) => v === k);
    return (
      <SettingRow key={k} id={`apply-${k}`} label={label} error={bad} {...(voluntary && STACK)}>
        {isSel(k) ? (
          <select {...flags} className={cn(SELECT, voluntary && 'w-full')}>
            <option value="">Not set</option>
            {[...(ApplyDetails.shape[k].unwrap() as unknown as { options: readonly string[] }).options].sort((a, b) => Number(DECLINE.has(a)) - Number(DECLINE.has(b)))
              .map((o) => <option key={o} value={o}>{DECLINE.has(o) ? 'Decline to answer' : o}</option>)}
          </select>
        ) : <Input {...flags} readOnly={flow.busy} placeholder={placeholder} className={cn('w-full bg-card', CONTROL, BOX)} />}
      </SettingRow>
    );
  };
  return (
    <>
      <div onKeyDown={onKeyDown}>
        <Section id="application-details" title="Application details" hint="What Fill the form puts in application forms. Blanks are left for you.">
          {DETAILS.map(row)}
          <p className="pt-2.5 text-sm text-muted-foreground">When a form asks for a resume, Fill the form attaches {p.applyResumeSource === 'general'
            ? <><b className="wrap-anywhere">{p.applyResume}</b>, your approved general resume</>
            : <>your uploaded {p.resumeFile ? <b className="wrap-anywhere">{p.resumeFile}</b> : 'resume (none yet: upload one under Resume and preferences)'}</>}, or the job&apos;s own resume when it has one. Cover letters, &quot;why us&quot; and other paragraph questions are drafted from your resume and the post, for you to check on the form.</p>
          <p className="text-sm text-muted-foreground">Answers to other questions: <a href="#saved-answers" className="inline-block min-h-6 underline">Saved answers</a></p>
        </Section>
        <Section title="Voluntary questions" hint="US forms ask these. You may decline.">
          <div className="[&>*:last-child]:border-b-0">
            <SettingRow id="apply-fillSelfId" label={SWITCH} width="w-auto" text="basis-0 max-[840px]:basis-0"
              hint={<>{/* The other state's hint, unseen and unread, holds its room: the row keeps its height when the switch flips. */}
                <span data-other={on ? SWITCH_HINT.off : SWITCH_HINT.on} className="grid after:invisible after:content-[attr(data-other)] after:[grid-area:1/1]"><span className="[grid-area:1/1]">{on ? SWITCH_HINT.on : SWITCH_HINT.off}</span></span><span className="block">Other wording? AI sees only that question, options, answer.</span></>}
              below={fill.error && <p id="apply-fillSelfId-m" role="alert" className="text-destructive">{fill.error}</p>}>
              <Toggle id="apply-fillSelfId" on={on} label={SWITCH} disabled={swPut.isPending} describedBy={fill.error ? 'apply-fillSelfId-h apply-fillSelfId-m' : 'apply-fillSelfId-h'} onFlip={() => fill.change(!on)} />
            </SettingRow>
            {VOLUNTARY.map(row)}
          </div>
          <p className="pt-2.5 text-sm text-muted-foreground">“Not set” questions are left for you.</p>
          <p className="text-sm text-muted-foreground">Form without “Decline to answer”?</p>
          <p className="text-sm text-muted-foreground">Optional stays blank. Required is left for you.</p>
        </Section>
      </div>
      {children}
      {(dirty || flow.busy) && <SaveBar name="Application answers" busy={flow.busy} error={put.isError && !named && put.error.message} onSave={() => void save()} onDiscard={discard} />}
    </>
  );
}
