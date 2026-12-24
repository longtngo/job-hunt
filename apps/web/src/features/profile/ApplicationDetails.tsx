import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { ApplyDetails, type ProfileData } from '@jh/shared';
import { Input } from '@/components/ui/input';
import { inputRefused } from '@/api/client';
import { useLostSave } from '@/api/hooks';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { cn } from '@/lib/utils';
import { ApplySettings } from './ApplySettings';
import { useUnsaved } from './leave';
import { BOX, CONTROL, enterSaves, SaveBar, Section, SELECT, SettingRow, toTitle } from './SettingRow';
import { usePatchProfile, type ProfilePatch } from './usePatchProfile';

type Text = 'fullName' | 'email' | 'phone' | 'city' | 'linkedin' | 'website' | 'earliestStart';
type Sel = 'authorizedUs' | 'sponsorship' | 'employment' | 'gender' | 'race' | 'veteran' | 'disability';
type Field = [key: Text | Sel, label: string, placeholder?: string];
const DETAILS: Field[] = [['fullName', 'Full name'], ['email', 'Email'], ['phone', 'Phone'], ['city', 'City'], ['authorizedUs', 'Authorized to work in the US'], ['sponsorship', 'Needs visa sponsorship'],
  ['employment', 'Employment status'], ['linkedin', 'LinkedIn URL'], ['website', 'Website or GitHub', 'optional'], ['earliestStart', 'Earliest start']];
const VOLUNTARY: Field[] = [['gender', 'Gender'], ['race', 'Race / ethnicity'], ['veteran', 'Veteran status'], ['disability', 'Disability status']];
const KEYS = [...DETAILS, ...VOLUNTARY].map(([k]) => k);
const isSel = (k: Text | Sel): k is Sel => 'options' in ApplyDetails.shape[k].unwrap();
const KEY = 'settings:apply';
/** The server's refusal of a field, in plain words. */
const plain = (label: string, message: string) => {
  const most = message.match(/<=(\d+) characters/)?.[1];
  return most ? `${label}: at most ${most} characters.` : `${label}: that value was not accepted.`;
};

/** Application answers while Apply for me is on: what the agent puts in application forms, then `children` (the saved answers), then
 * how it applies. One Save for every typed field of the page; only what was changed is sent. */
export function ApplicationDetails({ p, children }: { p: ProfileData; children?: React.ReactNode }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const drafts = useDrafts<object>();
  const saved = { ...(Object.fromEntries(KEYS.map((k) => [k, p.apply[k] ?? ''])) as Record<Text | Sel, string>), keep: String(p.applyKeepOpenMin) };
  const { value: f, set, clear, dirty } = useDraft(KEY, saved);
  const last = useRef<Element>(null); // the field last typed in: focus stays in its part once the Save bar goes
  const flow = useSave(KEY, () => { clear(); toTitle(last.current); });
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    const mine = Object.keys(drafts.get(KEY) ?? {});
    const apply: Record<string, unknown> = Object.fromEntries(KEYS.filter((k) => mine.includes(k)).map((k) => [k, f[k].trim() || null]));
    const body: ProfilePatch = { ...(Object.keys(apply).length && { apply: apply as ProfilePatch['apply'] }), ...(mine.includes('keep') && { applyKeepOpenMin: Number(f.keep) }) };
    const s = track('apply-save', "Couldn't save your application answers. Nothing was changed.");
    flow.save(() => put.mutateAsync(body), () => { flushSync(clear); toTitle(last.current); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); flushSync(clear); toTitle(last.current); };
  useUnsaved(dirty, { name: 'Application answers', busy: flow.busy, save, discard });
  const refused = inputRefused(put.error) ? put.error.message : '';
  const named = KEYS.find((k) => refused.startsWith(`apply.${k}: `)); // the field a 400 names; any other error, or a name this form lacks, marks none
  const keepBad = refused.startsWith('applyKeepOpenMin: ') ? refused.replace('applyKeepOpenMin: ', '') : undefined;
  const edit = (k: keyof typeof saved) => (e: { target: Element & { value: string } }) => { if (flow.busy) return; last.current = e.target; if (k === named || (k === 'keep' && keepBad)) put.reset(); set(k, e.target.value); };
  const onKeyDown = enterSaves(dirty, save);
  const row = ([k, label, placeholder]: Field) => {
    const bad = named === k ? plain(label, refused) : undefined;
    const flags = { id: `apply-${k}`, value: f[k], onChange: edit(k), 'aria-invalid': bad ? true : undefined, 'aria-describedby': bad ? `apply-${k}-m` : undefined };
    return (
      <SettingRow key={k} id={`apply-${k}`} label={label} error={bad}>
        {isSel(k) ? (
          <select {...flags} className={SELECT}>
            <option value="">Not set</option>
            {(ApplyDetails.shape[k].unwrap() as unknown as { options: readonly string[] }).options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : <Input {...flags} readOnly={flow.busy} placeholder={placeholder} className={cn('w-full bg-card', CONTROL, BOX)} />}
      </SettingRow>
    );
  };
  return (
    <>
      <div onKeyDown={onKeyDown}>
        <Section id="application-details" title="Application details" hint="What the agent puts in application forms. Blanks are asked when a form needs them.">
          {DETAILS.map(row)}
          <p className="pt-2.5 text-sm text-muted-foreground">When a form asks for a resume, the agent attaches your uploaded {p.resumeFile ? <b className="wrap-anywhere">{p.resumeFile}</b> : 'resume (none yet: upload one under Resume and preferences)'}. Cover letters, &quot;why us&quot; and other paragraph questions are drafted from your resume and the post, and the run waits for you to confirm or edit each one.</p>
          <p className="text-sm text-muted-foreground">Answers to other questions: <a href="#saved-answers" className="inline-block min-h-6 underline">Saved answers</a></p>
        </Section>
        <Section title="Voluntary questions" hint="US forms ask these and you may decline. The agent never guesses them.">{VOLUNTARY.map(row)}</Section>
      </div>
      {children}
      <ApplySettings p={p} keep={f.keep} keepError={keepBad} busy={flow.busy} onKeep={edit('keep')} onKeyDown={onKeyDown} />
      {(dirty || flow.busy) && <SaveBar name="Application answers" busy={flow.busy} error={put.isError && !named && !keepBad && put.error.message} onSave={() => void save()} onDiscard={discard} />}
    </>
  );
}
