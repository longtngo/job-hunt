import { useState } from 'react';
import { PlusIcon } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useIntegrations } from '@/api/hooks';
import { Act, Section, useKeepFocus } from '@/features/profile/SettingRow';
import { AddIntegrationDialog } from './AddIntegrationDialog';
import { GreenhouseRow } from './GreenhouseRow';
import { LinkedinRow } from './LinkedinRow';

type Wizard = { start: 1 | 2; site?: 'linkedin' | 'greenhouse' };

export function IntegrationsPage() {
  const { data, isError } = useIntegrations();
  const [wizard, setWizard] = useState<Wizard | null>(null); // Add opens step 1; Log in opens step 2 of its own service
  const keep = useKeepFocus();
  const linkedin = data?.linkedin;
  const greenhouse = data?.greenhouse?.added ? data.greenhouse : undefined; // an older API has no greenhouse: not added
  const none = !linkedin?.added && !greenhouse;
  // One filled button on the page: the first account that needs a login.
  const liFirst = !!linkedin?.added && linkedin.login.state !== 'ok';
  const add = (filled: boolean) => <Act variant={filled ? 'default' : 'outline'} onClick={() => setWizard({ start: 1 })}><PlusIcon aria-hidden />Add account</Act>;
  return (
    <div ref={keep.ref}>
      {!linkedin ? (isError ? <p className="py-3 text-sm">Couldn't load your integrations.</p> : <Skeleton className="my-3 h-40 w-full" />) : (
        <>
          {none && (
            <Section title="Job sites">
              <p className="mb-3 text-sm">No accounts yet. Log in to LinkedIn, so the app can read job links there as you.</p>
              {add(true)}
            </Section>
          )}
          {linkedin.added && <LinkedinRow li={linkedin} filled={liFirst} pageFilled={liFirst || (!!greenhouse && greenhouse.login.state !== 'ok')} onLogin={() => setWizard({ start: 2, site: 'linkedin' })} />}
          {greenhouse && <GreenhouseRow gh={greenhouse} filled={!liFirst} onLogin={() => setWizard({ start: 2, site: 'greenhouse' })} />}
          {!none && !(linkedin.added && greenhouse) && <div className="py-3">{add(false)}</div>}
          {wizard && <AddIntegrationDialog start={wizard.start} site={wizard.site} linkedinAdded={linkedin.added} greenhouseAdded={!!greenhouse} onClose={() => setWizard(null)} />}
        </>
      )}
    </div>
  );
}
