import { useEffect, useRef, useState } from 'react';
import { copy } from '@jh/shared';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AiToolsPage } from '@/features/ai-tools/AiToolsPage';
import { IntegrationsPage } from '@/features/integrations/IntegrationsPage';
import { ClaudeAccount } from '@/features/firstrun/FirstRun';
import { useApplyEnabled } from '@/api/hooks';
import { ApplySettings } from './ApplySettings';
import { ChatSettings } from './ChatSettings';
import { LabsSettings } from './LabsSettings';
import { ExtensionSettings } from './ExtensionSettings';
import { ProfilePage } from './ProfilePage';

const NARROW = '(max-width: 639px)';
// Radix needs the real orientation for aria and arrow keys; CSS alone would leave it vertical on a phone.
const useNarrow = () => {
  const [narrow, setNarrow] = useState(() => !!window.matchMedia?.(NARROW).matches);
  useEffect(() => {
    const m = window.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
};

export type SettingsTab = 'list' | 'profile' | 'scoring' | 'learned' | 'apply' | 'integrations' | 'ai-tools' | 'app' | 'extension' | 'labs';

// Under 640 px the tab list is a row above the content; from sm up it is a column on the left. `tab`: the App's choice (See what the
// scorer learned must land on Profile, Change when it stops on Apply for me); without it the page keeps its own.
export function SettingsPage({ tab, onTab, addSource, onAddSourceDone }: { tab?: SettingsTab; onTab?: (t: SettingsTab) => void; addSource?: boolean; onAddSourceDone?: () => void; onInbox?: () => void }) {
  const narrow = useNarrow();
  const applyOn = useApplyEnabled();
  const list = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState(tab); // the page's own choice when the App gives none
  // Under 640 px the strip scrolls sideways: keep the active tab in view on mount and when it changes.
  useEffect(() => {
    if (!narrow) return;
    let cancelled = false;
    const show = () => list.current?.querySelector('[data-state="active"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    show();
    // The web font changes the tab widths; scroll again once it is in, unless the tab, the width or the page changed first.
    document.fonts?.ready.then(() => { if (!cancelled) show(); });
    return () => { cancelled = true; };
  }, [narrow, tab, picked]);
  return (
    <Tabs value={tab === 'apply' && !applyOn ? 'profile' : tab} onValueChange={(v) => { setPicked(v as SettingsTab); onTab?.(v as SettingsTab); }} defaultValue="profile" orientation={narrow ? 'horizontal' : 'vertical'} className="mx-auto w-full max-w-4xl flex-col gap-0 p-4 sm:flex-row sm:gap-6">
      <TabsList ref={list} className="w-full max-sm:justify-start max-sm:overflow-x-auto group-data-vertical/tabs:flex-row sm:w-40 sm:group-data-vertical/tabs:flex-col">
        <TabsTrigger value="profile">Profile</TabsTrigger>
        {applyOn && <TabsTrigger value="apply">Apply for me</TabsTrigger>}
        <TabsTrigger value="integrations">Integrations</TabsTrigger>
        <TabsTrigger value="ai-tools">AI tools</TabsTrigger>
        <TabsTrigger value="chat">Chat</TabsTrigger>
        <TabsTrigger value="labs">Labs</TabsTrigger>
        <TabsTrigger value="extension">{copy.extension.tab}</TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="min-w-0"><ClaudeAccount /><ProfilePage /></TabsContent>
      {applyOn && <TabsContent value="apply" className="min-w-0"><ApplySettings /></TabsContent>}
      <TabsContent value="integrations" className="min-w-0"><IntegrationsPage /></TabsContent>
      <TabsContent value="ai-tools" className="min-w-0"><AiToolsPage openAdd={addSource} onOpened={onAddSourceDone} /></TabsContent>
      <TabsContent value="chat" className="min-w-0"><ChatSettings /></TabsContent>
      <TabsContent value="labs" className="min-w-0"><LabsSettings /></TabsContent>
      <TabsContent value="extension" className="min-w-0"><ExtensionSettings /></TabsContent>
    </Tabs>
  );
}
