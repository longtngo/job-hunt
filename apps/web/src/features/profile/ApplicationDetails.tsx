import { useEffect, useId, useRef, useState } from 'react';
import { ApplyDetails, type ProfileData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { inputRefused } from '@/api/client';
import { useOnce, usePatchProfile, type ProfilePatch } from '@/api/hooks';

type Text = 'fullName' | 'email' | 'phone' | 'city' | 'linkedin' | 'website' | 'earliestStart';
type Sel = 'authorizedUs' | 'sponsorship' | 'employment' | 'gender' | 'race' | 'veteran' | 'disability';
const CONTACT: [Text, string, string?][] = [['fullName', 'Full name'], ['email', 'Email'], ['phone', 'Phone'], ['city', 'City'], ['linkedin', 'LinkedIn URL'], ['website', 'Website or GitHub', 'optional']];
const WORK: [Sel, string][] = [['authorizedUs', 'Authorized to work in the US'], ['sponsorship', 'Needs visa sponsorship'], ['employment', 'Employment status']];
const VOLUNTARY: [Sel, string][] = [['gender', 'Gender'], ['race', 'Race / ethnicity'], ['veteran', 'Veteran status'], ['disability', 'Disability status']];
const KEYS = [...CONTACT, ['earliestStart'], ...WORK, ...VOLUNTARY].map(([k]) => k as Text | Sel);
const BASICS: Text[] = ['fullName', 'email', 'phone', 'city'];
const options = (k: Sel): readonly string[] => ApplyDetails.shape[k].unwrap().options;

const GRID = 'grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(240px,1fr))]';
const SUB = 'mt-4 border-t pt-3';
const FIELD = 'grid gap-1.5 text-sm font-medium';
const SELECT = 'h-9 max-sm:h-10 w-full min-w-0 rounded-md border bg-transparent px-2 text-sm font-normal';

/** Profile, Application details: what the agent puts in application forms. A save sends the fields you changed; blank text and Not set unset one. */
export function ApplicationDetails({ p }: { p: ProfileData }) {
  const put = usePatchProfile();
  const { once, pending } = useOnce();
  const id = useId();
  const kept = () => Object.fromEntries(KEYS.map((k) => [k, p.apply[k] ?? '']));
  const [v, setV] = useState<Record<string, string>>(kept);
  // Fields you changed since the last save keep your text; the rest follow the profile (the basics card may have saved them).
  const touched = useRef(new Map<string, string>()); // each with the value it had when you first changed it
  useEffect(() => { setV((o) => ({ ...kept(), ...Object.fromEntries([...touched.current.keys()].map((k) => [k, o[k]])) })); }, [p.apply]); // eslint-disable-line react-hooks/exhaustive-deps
  const [saved, setSaved] = useState(false);
  const errId = `${id}-err`;
  const named = inputRefused(put.error) ? put.error.message.match(/^apply\.(\w+): /)?.[1] : undefined; // the field a 400 names; any other error, or a name this form lacks, marks none
  const flag = (k: string) => (named === k ? { 'aria-invalid': true, 'aria-describedby': errId } : {});
  const set = (k: string) => (e: { target: { value: string } }) => { if (k === named) put.reset(); setSaved(false); if (!touched.current.has(k)) touched.current.set(k, v[k]); setV((o) => ({ ...o, [k]: e.target.value })); };
  const save = () => {
    const next: Record<string, unknown> = {};
    for (const [k, before] of touched.current) { const x = v[k].trim(); if (x !== before) next[k] = x || null; }
    // All four basics set here is the same check the basics card asks for once, so it no longer asks.
    if (!p.apply.basicsConfirmed && BASICS.every((k) => v[k].trim())) next.basicsConfirmed = true;
    const sent = [...touched.current.keys()];
    once('save', async () => { await put.mutateAsync({ apply: next as ProfilePatch['apply'] }); for (const k of sent) touched.current.delete(k); setSaved(true); });
  };
  const text = ([k, label, placeholder]: [Text, string, string?]) => (
    <div key={k} className={FIELD}><label htmlFor={`${id}-${k}`}>{label}</label><Input id={`${id}-${k}`} {...flag(k)} className="font-normal max-sm:h-10" placeholder={placeholder} value={v[k]} onChange={set(k)} /></div>
  );
  const select = ([k, label]: [Sel, string]) => (
    <div key={k} className={FIELD}><label htmlFor={`${id}-${k}`}>{label}</label>
      <select id={`${id}-${k}`} {...flag(k)} className={SELECT} value={v[k]} onChange={set(k)}>
        {options(k).map((o) => <option key={o} value={o}>{o}</option>)}
        <option value="">Not set</option>
      </select>
    </div>
  );
  return (
    <div className="max-sm:[&_button]:min-h-10">
      <div className={GRID}>{CONTACT.map(text)}</div>
      <div className={SUB}><div className={GRID}>{WORK.map(select)}{text(['earliestStart', 'Earliest start'])}</div></div>
      <div className={SUB}>
        <h3 className="text-sm font-semibold">Voluntary self-identification</h3>
        <p className="mb-2 text-xs text-muted-foreground">US forms ask these and you may decline. The agent never guesses them.</p>
        <div className={GRID}>{VOLUNTARY.map(select)}</div>
      </div>
      <div className={SUB}>
        <h3 className="text-sm font-semibold">Resume and essays</h3>
        <p className="text-sm">When a form asks for a resume, the agent attaches your uploaded {p.resumeFile ? <b>{p.resumeFile}</b> : 'resume (none yet: upload one under Resume)'}. Cover letters, &quot;why us&quot; and other paragraph questions are drafted from your resume and the post, and the run waits for you to confirm or edit each one.</p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button disabled={pending('save')} onClick={save}>Save</Button>
        {saved && <span role="status" className="text-sm">Saved</span>}
        {put.isError && <span id={errId} role="alert" className="text-sm text-destructive">{put.error.message}</span>}
        <span className="text-xs text-muted-foreground">Saved answers to other questions: <a href="#saved-answers" className="underline">Saved answers</a></span>
      </div>
    </div>
  );
}
