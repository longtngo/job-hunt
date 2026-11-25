import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useIntegrations } from '@/api/hooks';
import { AddIntegrationDialog } from './AddIntegrationDialog';
import { LinkedinRow } from './LinkedinRow';

export function IntegrationsPage() {
  const { data, isError } = useIntegrations();
  const [wizard, setWizard] = useState<1 | 2 | null>(null); // Add opens step 1; Log in opens step 2
  if (isError && !data) return <div className="p-4 text-sm">Could not load your integrations.</div>;
  if (!data) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  const { linkedin } = data;
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Integrations</h2>
        <Button variant={linkedin.added ? 'outline' : 'default'} onClick={() => setWizard(1)}>Add integration</Button>
      </div>
      {linkedin.added ? <LinkedinRow li={linkedin} onLogin={() => setWizard(2)} /> : (
        <div className="mt-4 rounded-lg bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
          <div className="text-base font-medium text-foreground">No integrations yet</div>
          Connect a service so the app can read it as you. LinkedIn is the first one.
        </div>
      )}
      {wizard && <AddIntegrationDialog start={wizard} linkedinAdded={linkedin.added} onClose={() => setWizard(null)} />}
    </section>
  );
}
