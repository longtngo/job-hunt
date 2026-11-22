import { APICallError, LoadAPIKeyError } from 'ai';
import type { ErrorKind } from '@jh/shared';
import type { Classify } from '../pipeline/pipeline.service';
import { AiTimeout } from './tasks';
import { ReaderError } from '../reader/page-reader';

const BY_ERROR_KIND = new Map<string, ErrorKind>(Object.entries({
  rate_limit: 'ai_quota',
  billing_error: 'ai_billing',
  account_on_hold: 'ai_billing',
  model_not_found: 'ai_config',
  verification_required: 'ai_config',
  cloud_credential_error: 'ai_config',
} satisfies Record<string, ErrorKind>));

/** Kinds that pause Claude: the queue re-queues the run and waits for Resume (pipeline.service). */
export const AI_PAUSE: ErrorKind[] = ['ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'ai_cli_missing'];

/** Positive matches only; anything unrecognised is 'unknown'. */
export const classify: Classify = (err) => {
  if (err instanceof AiTimeout) return 'ai_timeout';
  if (err instanceof ReaderError) return err.kind;
  if (LoadAPIKeyError.isInstance(err)) return 'ai_auth';
  if (APICallError.isInstance(err)) {
    const data = err.data;
    if (typeof data !== 'object' || data === null) return 'unknown';
    const { errorKind, code } = data as { errorKind?: unknown; code?: unknown };
    if (code === 'ENOENT') return 'ai_cli_missing';
    return (typeof errorKind === 'string' && BY_ERROR_KIND.get(errorKind)) || 'unknown';
  }
  return 'unknown';
};
