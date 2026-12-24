import { useQueryClient } from '@tanstack/react-query';
import type { ApplyDetails, ApplyReviewAt, ApplyStop, AutoDismiss, BreakdownKey, DupAuto, Preferences, ProfileData } from '@jh/shared';
import { api } from '@/api/client';
import { useApi } from '@/api/hooks';

/** Only what the person changed: the server merges it, so a page showing old values puts nothing else back. Chips go as what was
 * added and removed. */
export type ProfilePatch = { preferences?: Partial<Omit<Preferences, 'dealbreakers'>> & { dealbreakers?: { add: string[]; remove: string[] } }; autoDismiss?: Partial<AutoDismiss>; dupAuto?: Partial<DupAuto>; scoreWeights?: Partial<Record<BreakdownKey, number>>; homeCity?: string | null;
  apply?: { [K in keyof ApplyDetails]?: ApplyDetails[K] | null }; applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; applyKeepOpenMin?: number; toolCalls?: number };

/** The answer replaces the cached profile. It resolves to the stored values this write replaced, for the fields it sent: what an Undo
 * sends back, whatever this page was showing. */
export function usePatchProfile() {
  const qc = useQueryClient();
  return useApi(async (b: ProfilePatch) => {
    const { replaced, ...profile } = await api<ProfileData & { replaced: ProfilePatch }>('PATCH', 'profile', b);
    qc.setQueryData(['profile'], profile);
    return replaced;
  }, ['profile', 'integrations', 'learning', 'ai-tools'], { silent: true }, { id: 'profile-put' });
}
