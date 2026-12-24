import { toast } from '@/lib/messages';
import { ApiError } from './client';
import { createQueryClient } from './query-client';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: { error: vi.fn() } }));

describe('production query retry', () => {
  const retry = createQueryClient().getDefaultOptions().queries?.retry as (n: number, e: Error) => boolean;
  it.each([[new ApiError(500, 'x')], [new ApiError(503, 'x')], [new ApiError(403, 'x')], [new Error('x')]])('retries %s once, never twice', (e) => {
    expect([retry(0, e), retry(1, e)]).toEqual([true, false]);
  });
  it('never retries a 404: it is the answer, not an outage', () => { expect([retry(0, new ApiError(404, 'x')), retry(1, new ApiError(404, 'x'))]).toEqual([false, false]); });
});

describe('mutation errors', () => {
  const fail = (meta?: Record<string, unknown>) =>
    createQueryClient().getMutationCache().config.onError?.(new Error('boom'), undefined, undefined, { meta } as never, undefined as never);
  beforeEach(() => vi.mocked(toast.error).mockClear());

  it('toast by default', () => { fail(); expect(toast.error).toHaveBeenCalledWith('boom'); });
  it('silent mutations do not toast', () => { fail({ silent: true }); expect(toast.error).not.toHaveBeenCalled(); });
});
