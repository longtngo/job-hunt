import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from './db';

let home: string;
let h: Awaited<ReturnType<typeof openDb>>;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-mcp-'));
  h = await openDb(home);
});
afterEach(() => {
  h.close();
  rmSync(home, { recursive: true, force: true });
});

const ins = (kind: string) => h.sqlite.prepare("insert into mcp_servers(name,kind,config_json,created_at) values ('n',?,'{}',0)").run(kind);

describe('mcp_servers', () => {
  it('allows one reports row', () => {
    ins('reports');
    expect(() => ins('reports')).toThrow(/UNIQUE constraint failed/);
  });
  it('allows many custom rows, and a custom beside the reports row', () => {
    ins('reports');
    ins('custom');
    expect(() => ins('custom')).not.toThrow();
  });
  it('defaults: enabled, no features, no test', () => {
    ins('custom');
    expect(h.sqlite.prepare('select enabled, features_json as f, test_json as t from mcp_servers').get()).toEqual({ enabled: 1, f: '[]', t: null });
  });
});
