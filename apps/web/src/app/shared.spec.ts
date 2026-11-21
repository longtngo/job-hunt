import { urlKey } from '@jh/shared';

describe('@jh/shared resolves from web', () => {
  it('imports the shared lib', () => {
    expect(urlKey('not a url')).toEqual({ invalid: true });
  });
});
