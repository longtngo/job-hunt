import { describe, expect, it, vi } from 'vitest';
import { settingsFor } from './models';

vi.mock('../shell/shell-mode', () => ({ SHELL: { claudeBin: '/app/res/claude bin', token: 't' } }));

describe('settingsFor in shell mode', () => {
  it('points at the bundled CLI and loads no setting sources', () => {
    const s = settingsFor('parse', [], '/c');
    expect(s.pathToClaudeCodeExecutable).toBe('/app/res/claude bin');
    expect(s.settingSources).toEqual([]);
    expect(s.strictMcpConfig).toBe(true);
  });
});
