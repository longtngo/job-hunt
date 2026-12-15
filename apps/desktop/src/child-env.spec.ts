import { join } from 'node:path';
import { apiEnv, childEnv } from './child-env';

describe('childEnv', () => {
  it('keeps the allowlist only, then adds vars', () => {
    expect(
      childEnv({ ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't', NODE_OPTIONS: 'x', PATH: '/bin' }, { PORT: '1' }),
    ).toEqual({ PATH: '/bin', PORT: '1' });
  });
  it('keeps every allowlisted name', () => {
    const p = { PATH: 'a', HOME: 'b', USER: 'c', LOGNAME: 'd', LANG: 'e', LC_ALL: 'f', SHELL: 'g' };
    expect(childEnv(p, {})).toEqual(p);
  });
  it('drops secrets even when passed in vars', () => {
    const vars = {
      ANTHROPIC_BASE_URL: 'u',
      CLAUDE_CODE_X: 'x',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: 'd',
      PLAYWRIGHT_DOWNLOAD_HOST: 'h',
      PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: 'h2',
      PORT: '1',
    };
    expect(childEnv({}, vars)).toEqual({ PORT: '1' });
  });
  it('does not drop near-misses', () => {
    const vars = { PLAYWRIGHT_BROWSERS_PATH: '/p', MY_ANTHROPIC_X: '1', CLAUDE_X: '2' };
    expect(childEnv({}, vars)).toEqual(vars);
  });
  it('a var wins over the parent value of the same name', () => {
    expect(childEnv({ HOME: '/a', PATH: '/p' }, { HOME: '/b' })).toEqual({ HOME: '/b', PATH: '/p' });
  });
  it('keeps hostile values verbatim and skips undefined', () => {
    const v = '-a b\n$x|[*]';
    expect(childEnv({ HOME: v, USER: undefined }, {})).toEqual({ HOME: v });
  });
});

describe('apiEnv', () => {
  const o = { userData: '/u/job-hunt', port: 4801, apiTmp: '/t/job-hunt', claudeBin: '/r/claude', webDir: '/r/web', packaged: true };
  const parent = { PATH: '/bin', HOME: '/home/friend', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/home/friend/.claude', JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake', NODE_OPTIONS: '--x' };

  it('the Claude login, data, browsers and temp folders are the app\'s own, never the friend\'s ~/.claude', () => {
    const e = apiEnv({ ...o, parent });
    expect(e).toEqual({
      PATH: '/bin',
      HOME: '/home/friend',
      JOB_HUNT_HOME: join('/u/job-hunt', 'home'),
      PORT: '4801',
      CLAUDE_BIN: '/r/claude',
      CLAUDE_CONFIG_DIR: join('/u/job-hunt', 'claude'),
      ENABLE_CLAUDEAI_MCP_SERVERS: '0',
      PLAYWRIGHT_BROWSERS_PATH: join('/u/job-hunt', 'browsers'),
      JOB_HUNT_WEB_DIR: '/r/web',
      TMPDIR: '/t/job-hunt',
      NO_COLOR: '1',
    });
  });
  it('the shell\'s own ANTHROPIC_* and CLAUDE_CODE_* never reach the child (I10)', () => {
    const e = apiEnv({ ...o, parent });
    expect(Object.keys(e).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_)/.test(k))).toEqual([]);
  });
  it('a packaged app ignores the fake AI and reader in its environment; an unpackaged run passes them on', () => {
    expect(apiEnv({ ...o, parent })).not.toHaveProperty('JOB_HUNT_AI');
    expect(apiEnv({ ...o, parent })).not.toHaveProperty('JOB_HUNT_READER');
    expect(apiEnv({ ...o, parent, packaged: false })).toMatchObject({ JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake' });
    expect(apiEnv({ ...o, parent: { PATH: '/bin' }, packaged: false })).not.toHaveProperty('JOB_HUNT_AI');
  });
});
