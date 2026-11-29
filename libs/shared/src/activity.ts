/** One kind per row of the activity log. */
export const ACTIVITY_KINDS = ['added', 'status', 'dismiss', 'rating', 'round', 'ai', 'learning', 'search'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export type ActivityWho = 'you' | 'ai' | 'app';

export interface ActivityEvent {
  at: string;
  kind: ActivityKind;
  who: ActivityWho;
  jobId: number | null;
  failed: boolean;
  applied: boolean;
  text: string;
  detail: string | null;
}

export interface ActivityData { events: ActivityEvent[] }
