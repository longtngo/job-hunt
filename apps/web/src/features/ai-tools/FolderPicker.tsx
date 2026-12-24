import { useState } from 'react';
import type { ReportsFolder } from '@jh/shared';
import { Input } from '@/components/ui/input';
import { fileCount, plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { BOX, CONTROL } from '@/features/profile/SettingRow';

const WORK = [/^uniexpress-/, /^uniuni/, /^unimap/, /^pickup-v2$/, /^delivery-api$/, /^bundle/, /^dcr-/, /^dispatch-/, /^prm/, /^netsuite-sync-defects$/, /^warehouse$/];
const UNSURE = [/^velrayo$/, /^data-download$/, /^routing-/, /^cost-optimization$/];

export const folderLabel = (name: string): 'work' | 'not sure' | null =>
  WORK.some((r) => r.test(name)) ? 'work' : UNSURE.some((r) => r.test(name)) ? 'not sure' : null;
/** Work and not-sure folders start unticked; everything else is ticked. */
export const defaultTicked = (name: string) => folderLabel(name) === null;
export const REDACTION = 'Before the AI sees any text, emails, phone numbers, ticket ids (like DCR-1234), IP addresses, tokens and passwords are replaced with [hidden].';

/** The files in the folders whose names are ticked. */
export const filesIn = (folders: ReportsFolder[], names: string[]) => folders.filter((f) => names.includes(f.name)).reduce((a, f) => a + f.files, 0);

/** The checklist: a filter box, a scrolling list (folder, its label, its file count) and the count line. */
export function FolderPicker({ folders, ticked, onChange, disabled }: { folders: ReportsFolder[]; ticked: string[]; onChange: (names: string[]) => void; disabled?: boolean }) {
  const [filter, setFilter] = useState('');
  const shown = folders.filter((f) => f.name.includes(filter));
  const files = filesIn(folders, ticked);
  const toggle = (name: string) => onChange(ticked.includes(name) ? ticked.filter((n) => n !== name) : [...ticked, name]);
  return (
    <div className="grid gap-2">
      <Input aria-label="Find a folder" placeholder="Find a folder" className={cn(CONTROL, BOX)} value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div data-testid="folder-list" className="max-h-56 overflow-y-auto rounded-lg border p-1 text-sm">
        {shown.length === 0 ? <p className="p-2 text-muted-foreground">No folder matches.</p> : shown.map((f) => {
          const label = folderLabel(f.name);
          return (
            <label key={f.name} className="flex min-h-9 items-center gap-2 rounded px-2 py-1 hover:bg-muted max-[839px]:min-h-11">
              <input type="checkbox" className="flex-none aria-disabled:opacity-50" checked={ticked.includes(f.name)} aria-disabled={disabled || undefined} onChange={() => { if (!disabled) toggle(f.name); }} />
              <span title={f.name} className="min-w-0 break-all">{f.name}</span>
              {label && <span className="flex-none text-mid">· {label}</span>}
              <span className="ml-auto flex-none whitespace-nowrap text-muted-foreground">{fileCount(f.files)}</span>
            </label>
          );
        })}
      </div>
      <p className="text-sm text-muted-foreground">{ticked.length} of {plural(folders.length, 'folder')} ticked · {fileCount(files)} the AI can search. Folders marked work start unticked.</p>
    </div>
  );
}
