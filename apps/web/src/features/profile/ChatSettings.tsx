import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { setShortcuts, showShortcuts, useShortcutsOn } from '@/features/shell/Shortcuts';
import { useTheme } from 'next-themes';
import { readAfterMove, saveAfterMove, type AfterMove } from '@/features/detail/afterMove';
import { setChatMeta, useChatMeta, type ChatMeta } from '@/features/chat/chatMeta';
import { RemoveApp } from '@/features/firstrun/FirstRun';
import { CONTROL, Section, SELECT, SettingRow, Toggle, undoable } from './SettingRow';

const AFTER_MOVE: [AfterMove, string, string][] = [
  ['next', 'Open the next job', 'In your Inbox.'],
  ['stay', 'Stay on the same job', 'In your Inbox. A Next job button takes you on.'],
  ['close', 'Close the job', 'In your Inbox. You pick the next one from the list.'],
];
const THEMES: [string, string][] = [['light', 'Light'], ['dark', 'Dark'], ['system', 'Same as system']];

/** What this browser remembers about how the app behaves. Every choice acts at once, with its Undo. */
export function AppSettings() {
  const [after, setAfter] = useState(readAfterMove);
  const { theme = 'system', setTheme } = useTheme();
  const meta = useChatMeta();
  const keys = useShortcutsOn();
  function choose<T>(id: string, label: string, was: T, next: T, write: (v: T) => void) {
    write(next);
    undoable(label, id, () => { write(was); return Promise.resolve(); });
  }
  const afterWrite = (v: AfterMove) => { setAfter(v); saveAfterMove(v); };
  const metaWrite = (v: ChatMeta) => setChatMeta(v);
  return (
    <>
      <Section>
        <SettingRow id="after-move" label="After you decide on a job" hint={AFTER_MOVE.find(([v]) => v === after)![2]}>
          <select id="after-move" aria-describedby="after-move-h" className={SELECT} value={after} onChange={(e) => choose('after-move', 'After you decide on a job', after, e.target.value as AfterMove, afterWrite)}>
            {AFTER_MOVE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </SettingRow>
        <SettingRow id="theme" label="Theme">
          <select id="theme" className={SELECT} value={theme} onChange={(e) => choose('theme', 'Theme', theme, e.target.value, setTheme)}>
            {THEMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </SettingRow>
        <SettingRow id="chat-meta" label="Always show the copy button and time under chat messages" hint="When off, they show when you point at a message. On a touch screen they always show." width="w-auto">
          <Toggle id="chat-meta" on={meta === 'always'} label="Always show the copy button and time under chat messages" describedBy="chat-meta-h" onFlip={() => choose('chat-meta', 'Copy button and time under chat messages', meta, meta === 'always' ? 'hover' : 'always', metaWrite)} />
        </SettingRow>
        <SettingRow id="shortcuts" label="Single-letter shortcuts" width="w-auto">
          <Toggle id="shortcuts" on={keys} label="Single-letter shortcuts" onFlip={() => choose('shortcuts', 'Single-letter shortcuts', keys, !keys, setShortcuts)} />
        </SettingRow>
        <Button variant="outline" className={`mt-3 ${CONTROL}`} onClick={showShortcuts}>See all shortcuts</Button>
      </Section>
      <RemoveApp />
    </>
  );
}
