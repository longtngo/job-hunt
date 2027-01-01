import { useContext } from 'react';
import type { JobResumeView } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ACT } from './LineEditor';
import { ResumeNav } from './open-review';

/** Why it cannot be made, with the one button that helps. */
export function Cannot({ cannot: { reason, action }, className }: { cannot: NonNullable<JobResumeView['cannot']>; className?: string }) {
  const nav = useContext(ResumeNav);
  return (
    <div className={cn('grid justify-items-start gap-2', className)}>
      <p>{reason}</p>
      {action === 'career' && <Button variant="outline" className={ACT} onClick={nav.career}>Open My career</Button>}
    </div>
  );
}
