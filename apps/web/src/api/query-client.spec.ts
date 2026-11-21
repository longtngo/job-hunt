import { toast } from 'sonner';
import { createQueryClient } from './query-client';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

it('production client retries once', () => {
  expect(createQueryClient().getDefaultOptions().queries?.retry).toBe(1);
});

describe('mutation errors', () => {
  const fail = (meta?: Record<string, unknown>) =>
    createQueryClient().getMutationCache().config.onError?.(new Error('boom'), undefined, undefined, { meta } as never, undefined as never);
  beforeEach(() => vi.mocked(toast.error).mockClear());

  it('toast by default', () => { fail(); expect(toast.error).toHaveBeenCalledWith('boom'); });
  it('silent mutations do not toast', () => { fail({ silent: true }); expect(toast.error).not.toHaveBeenCalled(); });
});
