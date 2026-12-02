import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readConfig } from './config';

const REFUSAL =
  'Refusing to use fake AI/reader against the default home; set JOB_HUNT_HOME';

describe('readConfig', () => {
  it('defaults to ~/.job-hunt on port 3333 with real AI and reader', () => {
    expect(readConfig({})).toEqual({
      home: join(homedir(), '.job-hunt'),
      port: 3333,
      fakeAi: false,
      fakeReader: false,
      allowCustomMcp: false,
    });
  });

  it('refuses fake AI without an explicit home', () => {
    expect(() => readConfig({ JOB_HUNT_AI: 'fake' })).toThrow(REFUSAL);
  });

  it('refuses fake reader without an explicit home', () => {
    expect(() => readConfig({ JOB_HUNT_READER: 'fake' })).toThrow(REFUSAL);
  });

  it('allows fakes with an explicit home', () => {
    const c = readConfig({
      JOB_HUNT_AI: 'fake',
      JOB_HUNT_READER: 'fake',
      JOB_HUNT_HOME: '/x',
      PORT: '3390',
    });
    expect(c).toEqual({
      home: resolve('/x'),
      port: 3390,
      fakeAi: true,
      fakeReader: true,
      allowCustomMcp: false,
    });
  });

  it.each(['JOB_HUNT_AI', 'JOB_HUNT_READER'])('%s set to anything but "fake" is refused, so a typo never runs real mode', (name) => {
    for (const v of ['FAKE', '1', 'true', 'real', ' fake']) {
      expect(() => readConfig({ [name]: v, JOB_HUNT_HOME: '/x' })).toThrow(new RegExp(`${name}.*"${v}".*fake`));
    }
  });

  it('an empty value counts as unset', () => {
    expect(readConfig({ JOB_HUNT_AI: '', JOB_HUNT_READER: '' })).toMatchObject({ fakeAi: false, fakeReader: false });
  });

  it.each(['abc', '0', '70000', '12.5', '-1'])('rejects PORT=%s', (p) => {
    expect(() => readConfig({ PORT: p })).toThrow(/PORT/);
  });

  it('allowCustomMcp: unset and empty are off, "1" is on', () => {
    expect(readConfig({}).allowCustomMcp).toBe(false);
    expect(readConfig({ JOB_HUNT_ALLOW_CUSTOM_MCP: '' }).allowCustomMcp).toBe(false);
    expect(readConfig({ JOB_HUNT_ALLOW_CUSTOM_MCP: '1' }).allowCustomMcp).toBe(true);
  });

  it.each(['yes', 'true', '0', ' 1'])('allowCustomMcp: %j is a typo and throws', (v) => {
    expect(() => readConfig({ JOB_HUNT_ALLOW_CUSTOM_MCP: v })).toThrow(
      `Invalid JOB_HUNT_ALLOW_CUSTOM_MCP: "${v}". Set it to "1" or leave it unset.`,
    );
  });
});
