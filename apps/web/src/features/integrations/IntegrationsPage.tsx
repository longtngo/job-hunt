import { useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { useIntegrations } from '@/api/hooks';
import { Act, Section, useKeepFocus } from '@/features/profile/SettingRow';
import { LinkedinLoginDialog } from './LinkedinLoginDialog';
import { LinkedinRow } from './LinkedinRow';

export function IntegrationsPage() {
  const { data, isError } = useIntegrations();
  const [login, setLogin] = useState(false);
  const keep = useKeepFocus();
  const linkedin = data?.linkedin;
  return (
    <div ref={keep.ref}>
      {!linkedin ? (isError ? <p className="py-3 text-sm">Couldn't load your accounts.</p> : <Skeleton className="my-3 h-40 w-full" />) : (
        <>
          {linkedin.added ? <LinkedinRow li={linkedin} filled={linkedin.login.state !== 'ok'} pageFilled={linkedin.login.state !== 'ok'} onLogin={() => setLogin(true)} /> : (
            <Section title="Job sites">
              <p className="mb-3 text-sm">No accounts yet. Log in to LinkedIn, so the app can read job links there as you.</p>
              <Act variant="default" onClick={() => setLogin(true)}>Log in to LinkedIn</Act>
            </Section>
          )}
          {login && <LinkedinLoginDialog added={linkedin.added} onClose={() => setLogin(false)} />}
        </>
      )}
    </div>
  );
}
