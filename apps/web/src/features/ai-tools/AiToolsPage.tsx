import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { PlusIcon } from 'lucide-react';
import { toast } from 'sonner';
import { TOOL_CALLS_MAX, TOOL_CALLS_MIN } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { inputRefused } from '@/api/client';
import { focusLost } from '@/lib/return-focus';
import { useAiTools, useApplyEnabled, useLostSave, useProfile } from '@/api/hooks';
import { useDraft, useSave } from '@/lib/drafts';
import { cn } from '@/lib/utils';
import { useUnsaved } from '@/features/profile/leave';
import { BOX, CONTROL, enterSaves, SaveBar, Section, SettingRow, toTitle, useKeepFocus } from '@/features/profile/SettingRow';
import { usePatchProfile } from '@/features/profile/usePatchProfile';
import { AddServer } from './AddServer';
import { FeatureGrid } from './FeatureGrid';
import { ServerRow } from './ServerRow';

const KEY = 'settings:tools';

/** Typed, so it waits for Save; the server checks 1-50 and its 400 shows under the box. */
function ToolCalls({ saved }: { saved: number }) {
  const put = usePatchProfile();
  const track = useLostSave();
  const { value: f, set, clear, dirty } = useDraft(KEY, { calls: String(saved) });
  const box = useRef<HTMLInputElement>(null);
  const flow = useSave(KEY, () => { clear(); toTitle(box.current); });
  const save = () => new Promise<boolean>((done) => {
    if (flow.busy) return done(false);
    const s = track('tool-calls-save', "Couldn't save the look-up limit. Nothing was changed.");
    flow.save(() => put.mutateAsync({ toolCalls: Number(f.calls) }), () => { flushSync(clear); toTitle(box.current); toast('Saved'); done(true); }, () => { s.failed(); done(false); });
  });
  const discard = () => { flow.drop(); put.reset(); flushSync(clear); toTitle(box.current); };
  useUnsaved(dirty, { name: 'Chat and AI tools', busy: flow.busy, save, discard });
  const bad = inputRefused(put.error) && dirty ? put.error.message.replace(/^toolCalls: /, '') : undefined;
  return (
    <>
      <div onKeyDown={enterSaves(dirty, save)}>
        <Section title="Limits">
          <SettingRow id="tool-calls" label="Most look-ups for one answer" hint="More can find better material, but answers take longer and cost more." error={bad} width="w-28">
            <Input ref={box} id="tool-calls" type="number" min={TOOL_CALLS_MIN} max={TOOL_CALLS_MAX} readOnly={flow.busy} className={cn('w-full bg-card text-right', CONTROL, BOX)} aria-invalid={bad ? true : undefined} aria-describedby={bad ? 'tool-calls-h tool-calls-m' : 'tool-calls-h'}
              value={f.calls} onChange={(e) => { if (flow.busy) return; put.reset(); set('calls', e.target.value); }} />
          </SettingRow>
        </Section>
      </div>
      {(dirty || flow.busy) && <SaveBar name="Chat and AI tools" busy={flow.busy} error={put.isError && !bad && put.error.message} onSave={() => void save()} onDiscard={discard} />}
    </>
  );
}

/** `openAdd`: open the add form when this page shows (the Side chat's "Add a source…"); `onOpened` tells the caller it did. */
export function AiToolsPage({ openAdd, onOpened }: { openAdd?: boolean; onOpened?: () => void }) {
  const { data, isError } = useAiTools();
  const applyOn = useApplyEnabled();
  const { data: profile } = useProfile();
  const [adding, setAdding] = useState(false);
  const [addedId, setAddedId] = useState<number | null>(null); // the tool just added is marked until the page is left
  const addButton = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const keep = useKeepFocus();
  const ready = !!data;
  useEffect(() => { if (openAdd && ready) { setAdding(true); onOpened?.(); } }, [openAdd, ready, onOpened]);
  const close = () => {
    const mine = focusLost(null) || !!form.current?.contains(document.activeElement); // not from a person busy elsewhere
    flushSync(() => setAdding(false));
    if (mine) addButton.current?.focus();
  };
  if (!data) return isError ? <p className="py-3 text-sm">Couldn't load your AI tools.</p> : <Skeleton className="my-3 h-40 w-full" />;
  return (
    <div ref={keep.ref}>
      <Section title="What the chat may use" hint="The post, company research, the score and your resume are always used.">
        {data.servers.length > 0 ? (
          <ul>{data.servers.map((s) => <ServerRow key={s.id} s={s} customAllowed={data.customAllowed} isNew={s.id === addedId} />)}</ul>
        ) : (
          <p className="text-sm">No tools yet. Add your reports, and the chat can use your own work in its answers.{applyOn && ' Essay drafts can use it too.'}</p>
        )}
        {adding
          ? <div ref={form}><AddServer data={data} onAdded={(s) => setAddedId(s.id)} onClose={close} /></div>
          : <Button ref={addButton} variant={data.servers.length ? 'outline' : 'default'} className={cn('mt-3', CONTROL)} onClick={() => setAdding(true)}><PlusIcon aria-hidden />Add a tool</Button>}
      </Section>
      <FeatureGrid servers={data.servers} customAllowed={data.customAllowed} />
      {profile && <ToolCalls saved={profile.toolCalls} />}
    </div>
  );
}
