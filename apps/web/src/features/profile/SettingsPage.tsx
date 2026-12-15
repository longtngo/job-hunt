import { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AiToolsPage } from '@/features/ai-tools/AiToolsPage';
import { IntegrationsPage } from '@/features/integrations/IntegrationsPage';
import { ClaudeAccount } from '@/features/firstrun/FirstRun';
import { ApplySettings } from './ApplySettings';
import { ChatSettings } from './ChatSettings';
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

export type SettingsTab = 'profile' | 'apply' | 'integrations' | 'ai-tools' | 'chat';

// Under 640 px the tab list is a row above the content; from sm up it is a column on the left. `tab`: the App's choice (See what the
// scorer learned must land on Profile, Change when it stops on Apply for me); without it the page keeps its own.
export function SettingsPage({ tab, onTab, addSource, onAddSourceDone }: { tab?: SettingsTab; onTab?: (t: SettingsTab) => void; addSource?: boolean; onAddSourceDone?: () => void }) {
  const narrow = useNarrow();
  return (
    <Tabs value={tab} onValueChange={(v) => onTab?.(v as SettingsTab)} defaultValue="profile" orientation={narrow ? 'horizontal' : 'vertical'} className="mx-auto w-full max-w-4xl flex-col gap-0 p-4 sm:flex-row sm:gap-6">
      <TabsList className="w-full group-data-vertical/tabs:flex-row sm:w-40 sm:group-data-vertical/tabs:flex-col">
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="apply">Apply for me</TabsTrigger>
        <TabsTrigger value="integrations">Integrations</TabsTrigger>
        <TabsTrigger value="ai-tools">AI tools</TabsTrigger>
        <TabsTrigger value="chat">Chat</TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="min-w-0"><ClaudeAccount /><ProfilePage /></TabsContent>
      <TabsContent value="apply" className="min-w-0"><ApplySettings /></TabsContent>
      <TabsContent value="integrations" className="min-w-0"><IntegrationsPage /></TabsContent>
      <TabsContent value="ai-tools" className="min-w-0"><AiToolsPage openAdd={addSource} onOpened={onAddSourceDone} /></TabsContent>
      <TabsContent value="chat" className="min-w-0"><ChatSettings /></TabsContent>
    </Tabs>
  );
}
