import { useQueryClient } from '@tanstack/react-query';
import type { AutoDismiss, BreakdownKey, DupAuto, Preferences, ProfileData } from '@jh/shared';
import { api } from '@/api/client';
import { useApi } from '@/api/hooks';

/** Only what the person changed: the server merges it, so a page showing old values puts nothing else back. */
export type ProfilePatch = { preferences?: Partial<Preferences>; autoDismiss?: Partial<AutoDismiss>; dupAuto?: Partial<DupAuto>; scoreWeights?: Partial<Record<BreakdownKey, number>>; homeCity?: string | null };

/** The answer replaces the cached profile. It resolves to the profile as it was when this write was sent (writes go one at a time, so
 * after every earlier one): what an Undo goes back to. */
export function usePatchProfile() {
  const qc = useQueryClient();
  return useApi(async (b: ProfilePatch) => {
    const before = qc.getQueryData<ProfileData>(['profile'])!;
    qc.setQueryData(['profile'], await api<ProfileData>('PATCH', 'profile', b));
    return before;
  }, ['profile', 'integrations', 'learning', 'ai-tools'], { silent: true }, { id: 'profile-put' });
}
