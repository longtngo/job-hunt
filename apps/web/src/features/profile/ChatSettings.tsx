import { useId, useState } from 'react';
import { Bubble } from '@/features/chat/SideChat';
import { MessageMeta } from '@/features/chat/MessageMeta';
import { setChatMeta, useChatMeta, type ChatMeta } from '@/features/chat/chatMeta';
import { cn } from '@/lib/utils';

const OPTS: [ChatMeta, string, string][] = [
  ['hover', 'On hover', 'Default. They show when you point at a message. On a touch screen they always show.'],
  ['always', 'Always', 'Under every message, all the time.'],
];

export function ChatSettings() {
  const meta = useChatMeta();
  const id = useId();
  const [at] = useState(() => new Date(new Date().setHours(9, 41, 0, 0)).toISOString()); // 9:41 AM today
  const ask = 'Have I done anything like their event-sourcing work?';
  const answer = 'Yes, two close matches: atlas and resource-broker.';
  return (
    <div>
      <h2 className="text-lg font-semibold">Chat</h2>
      <p className="mb-3 text-sm text-muted-foreground">How the side chat looks.</p>
      <div role="radiogroup" aria-labelledby={`${id}-h`} className="mb-4 grid gap-2 rounded-xl border bg-card p-4">
        <h3 id={`${id}-h`} className="text-base font-semibold">Show copy and time under messages</h3>
        {OPTS.map(([v, t, d], i) => (
          <label key={v} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 text-sm max-sm:min-h-10', meta === v && 'border-primary')}>
            <input type="radio" name={id} className="mt-1" checked={meta === v} aria-labelledby={`${id}-${i}`} aria-describedby={`${id}-${i}-d`} onChange={() => setChatMeta(v)} />
            <span><b id={`${id}-${i}`}>{t}</b><span id={`${id}-${i}-d`} className="block text-xs text-muted-foreground">{d}</span></span>
          </label>
        ))}
        <div role="group" aria-label="Preview" className="mt-1 grid gap-1 rounded-lg border bg-background p-3 text-sm">
          <span className="text-xs text-muted-foreground">Preview</span>
          <div className="group/msg grid justify-items-end gap-1">
            <Bubble text={ask} />
            <MessageMeta at={at} text={ask} side="user" />
          </div>
          <div className="group/msg grid gap-1">
            <p>{answer}</p>
            <MessageMeta at={at} text={answer} side="assistant" />
          </div>
        </div>
      </div>
    </div>
  );
}
