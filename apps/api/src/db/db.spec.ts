import Database from 'better-sqlite3';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { DbNewerThanApp, MigrationFailed, openDb } from './db';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-db-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const backups = () => readdirSync(join(home, 'backups')).filter((f) => f.endsWith('.sqlite')).sort();
const tables = (s: Database.Database) =>
  s
    .prepare("select name from sqlite_master where type='table' and name not like '%drizzle%' and name not like 'sqlite_%' order by name")
    .all()
    .map((r) => (r as { name: string }).name);

describe('openDb', () => {
  it('fresh home: creates dirs, tables, profile row, pragmas; no backup', async () => {
    const h = await openDb(home);
    expect(tables(h.sqlite)).toEqual(['apply_runs', 'career', 'chat_messages', 'duplicate_answers', 'job_posts', 'jobs', 'learn_runs', 'learned_prefs', 'link_changes', 'mcp_servers', 'profile', 'rating_events', 'report_files', 'report_scan', 'resume_drafts', 'resumes', 'rounds', 'runs', 'saved_answers', 'search_adapter_state', 'search_hits', 'search_runs', 'searches', 'sent_forms', 'sent_resumes', 'skill_list', 'skill_matches', 'status_events']);
    expect(h.sqlite.prepare("select \"notnull\" from pragma_table_info('jobs') where name = 'apply_again_at'").pluck().get()).toBe(0); // 0027: nullable, unset on every old row
    expect(existsSync(join(home, 'ai-cwd'))).toBe(true);
    expect(backups()).toEqual([]);
    expect(h.sqlite.prepare('select id, version, prefs_json p from profile').all()).toEqual([
      { id: 1, version: 1, p: '{}' },
    ]);
    expect(h.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(h.sqlite.pragma('secure_delete', { simple: true })).toBe(1);
    expect(h.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(() =>
      h.sqlite.prepare("insert into runs(job_id,kind,state,created_at) values (99,'read','queued',0)").run(),
    ).toThrow(/FOREIGN KEY/);
    h.close();
  });

  it('allows one running learn run at a time', async () => {
    const h = await openDb(home);
    const ins = (state: string) =>
      h.sqlite.prepare("insert into learn_runs(state,fresh,rated,weight,max_event_id,job_ids,sent_ids,started_at) values (?,0,0,0,0,'[]','[]',0)").run(state);
    ins('running');
    ins('done');
    ins('done');
    expect(() => ins('running')).toThrow(/UNIQUE/);
    h.close();
  });

  it('allows one running search run at a time, and its hit rows keep their foreign keys', async () => {
    const h = await openDb(home);
    h.sqlite.prepare("insert into searches(name,queries,sites,cap,created_at,updated_at) values ('s','q','',10,0,0)").run();
    const ins = (state: string) => h.sqlite.prepare("insert into search_runs(search_id,trigger,state,found,added,started_at) values (1,'manual',?,0,0,0)").run(state);
    ins('running');
    ins('done');
    expect(() => ins('running')).toThrow(/UNIQUE/);
    expect(() => h.sqlite.prepare("insert into search_runs(search_id,trigger,state,found,added,started_at) values (9,'manual','done',0,0,0)").run()).toThrow(/FOREIGN KEY/);
    const hit = (run: number, job: number | null) =>
      h.sqlite.prepare("insert into search_hits(run_id,url,url_key,title,snippet,verdict,job_id) values (?,'u','k','t','s','added',?)").run(run, job);
    hit(1, null);
    expect(() => hit(7, null)).toThrow(/FOREIGN KEY/);
    expect(() => hit(1, 5)).toThrow(/FOREIGN KEY/);
    const anyway = (job: number) => h.sqlite.prepare("update search_hits set added_anyway_job_id=? where id=1").run(job);
    expect(() => anyway(5)).toThrow(/FOREIGN KEY/);
    h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    expect(anyway(1).changes).toBe(1);
    expect(h.sqlite.prepare("select name from sqlite_master where type='index' and name='search_hits_url_key'").all()).toHaveLength(1);
    expect(h.sqlite.prepare("select name from sqlite_master where type='index' and name='search_hits_run_id'").all()).toHaveLength(1); // 0025: the per-run reads (the runs view's counts, the hits endpoint) use it
    h.close();
  });

  it('0031 indexes the reads of a moved copy: its newest status event and its answer row use an index, not a scan', async () => {
    const h = await openDb(home);
    const plan = (q: string) => (h.sqlite.prepare(`explain query plan ${q}`).all() as { detail: string }[]).map((r) => r.detail).join('\n');
    const search = /^SEARCH .* USING (COVERING )?INDEX/; // a SCAN line must fail this
    expect(plan('select id from status_events where job_id=1 order by id desc limit 1')).toMatch(search);
    expect(plan('select id from duplicate_answers where job_id=1 and run_id=2')).toMatch(search);
    expect(plan('select job_id, run_id from duplicate_answers where run_id in (1,2,3)')).toMatch(search); // the per-poll read filters by run only
    h.close();
  });

  it('takes a user-written preference with no criterion, direction or support', async () => {
    const h = await openDb(home);
    h.sqlite.prepare("insert into learned_prefs(text,origin,created_at,updated_at) values ('No travel','user',0,0)").run();
    expect(h.sqlite.prepare('select criterion, direction, support, state, rev from learned_prefs').get()).toEqual({ criterion: null, direction: null, support: null, state: 'active', rev: 0 });
    h.close();
  });

  it('indexes the per-job lookups of runs and rounds', async () => {
    const h = await openDb(home);
    const idx = (t: string) => (h.sqlite.prepare(`select name from pragma_index_list('${t}')`).all() as { name: string }[]).map((r) => r.name);
    expect(idx('runs')).toContain('runs_job_id_idx');
    expect(idx('rounds')).toContain('rounds_job_id_idx');
    expect(idx('rating_events')).toContain('rating_events_job_id_idx');
    expect(idx('chat_messages')).toContain('chat_messages_job_id_idx');
    h.close();
  });

  it('second open: one backup, taken before migrate, holding the pre-migrate data', async () => {
    (await openDb(home)).close();
    let seen: string[] | undefined;
    let backedUpTables: string[] = [];
    const spy = ((db: never, cfg: never) => {
      seen = backups();
      if (seen[0]) {
        const b = new Database(join(home, 'backups', seen[0]), { readonly: true });
        backedUpTables = tables(b);
        b.close();
      }
      return migrate(db, cfg);
    }) as typeof migrate;
    (await openDb(home, { migrate: spy })).close();
    expect(seen).toHaveLength(1);
    expect(backups()).toHaveLength(1);
    expect(backedUpTables).toContain('jobs');
  });

  const seed = (n: number, year = 2001) =>
    Array.from({ length: n }, (_, i) => {
      const name = `jobs-${year}-01-0${i + 1}T00-00-00.000Z.sqlite`;
      writeFileSync(join(home, 'backups', name), '');
      return name;
    });

  it('prunes to the newest 5: new backup survives, the oldest two go', async () => {
    (await openDb(home)).close();
    const old = seed(6);
    (await openDb(home)).close();
    const b = backups();
    expect(b).toHaveLength(5);
    expect(b.slice(0, 4)).toEqual(old.slice(2));
    expect(old).not.toContain(b[4]);
  });

  it('clock behind existing backups: the fresh backup is kept and is the newest', async () => {
    (await openDb(home)).close();
    const future = seed(5, 2999);
    (await openDb(home)).close();
    const b = backups();
    expect(b).toHaveLength(5);
    const fresh = b.filter((f) => !future.includes(f));
    expect(fresh).toHaveLength(1);
    expect(b[b.length - 1]).toBe(fresh[0]);
    expect(statSync(join(home, 'backups', fresh[0])).size).toBeGreaterThan(0);
  });

  it('backup captures WAL-resident data', async () => {
    const h = await openDb(home);
    h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    expect(statSync(join(home, 'jobs.sqlite-wal')).size).toBeGreaterThan(0);
    // second connection keeps the WAL un-checkpointed while openDb runs
    const h2 = await openDb(home);
    h2.close();
    h.close();
    const copy = new Database(join(home, 'backups', backups()[0]), { readonly: true });
    expect(copy.prepare('select url_key from jobs').pluck().all()).toEqual(['k']);
    copy.close();
  });

  it('a backup that cannot be pruned is logged, not fatal', async () => {
    (await openDb(home)).close();
    // an undeletable "backup" (a directory) that sorts oldest
    mkdirSync(join(home, 'backups', 'jobs-2001-01-01T00-00-00.000Z.sqlite'));
    seed(5, 2002);
    const h = await openDb(home);
    expect(h.sqlite.open).toBe(true);
    h.close();
    expect(backups().length).toBeGreaterThanOrEqual(6);
  });

  it('runs.round_id must reference an existing round', async () => {
    const h = await openDb(home);
    h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    expect(() =>
      h.sqlite.prepare("insert into runs(job_id,round_id,kind,state,created_at) values (1,99,'round','queued',0)").run(),
    ).toThrow(/FOREIGN KEY/);
    h.sqlite.prepare("insert into runs(job_id,kind,state,created_at) values (1,'read','queued',0)").run();
    h.close();
  });

  it('same-millisecond opens never overwrite a backup', async () => {
    (await openDb(home)).close();
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try {
      for (let i = 0; i < 3; i++) (await openDb(home)).close();
    } finally {
      vi.restoreAllMocks();
    }
    expect(backups()).toHaveLength(3);
  });

  it('fresh home: profile has auto-dismiss off at 6', async () => {
    const h = await openDb(home);
    expect(h.sqlite.prepare('select auto_dismiss_on, auto_dismiss_below from profile').all()).toEqual([
      { auto_dismiss_on: 0, auto_dismiss_below: 6 },
    ]);
    h.close();
  });

  it('a row holding 5 is moved to 6 and a row holding 7 is left alone', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0027'); // up to 0026: before the two columns and the raised line
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare('insert into profile(id, version, auto_dismiss_below) values (1, 7, 5), (2, 3, 7)').run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select id, version, auto_dismiss_below from profile order by id').all()).toEqual([
      { id: 1, version: 7, auto_dismiss_below: 6 },
      { id: 2, version: 3, auto_dismiss_below: 7 },
    ]);
    h.close();
  });

  it('a 0030 database upgrades through 0031: dup_auto_on 1, dup_auto_min 85, profile version kept, old events dup_run null', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0031'); // up to 0030
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('profile') where name like 'dup_auto%'").pluck().get()).toBe(0);
    before.prepare('insert into profile(id, version) values (1, 7)').run();
    before.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','done',0,0)").run();
    before.prepare("insert into status_events(job_id,to_status,at) values (1,'done',0)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select version, dup_auto_on, dup_auto_min from profile').all()).toEqual([{ version: 7, dup_auto_on: 1, dup_auto_min: 85 }]);
    expect(h.sqlite.prepare('select dup_run from status_events').all()).toEqual([{ dup_run: null }]);
    expect(h.sqlite.prepare('select count(*) from duplicate_answers').pluck().get()).toBe(0);
    h.close();
  });

  it('migration 0032: an existing profile row reads apply_enabled 1', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0032'); // up to 0031
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare('insert into profile(id, version) values (1, 7)').run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select version, apply_enabled from profile').all()).toEqual([{ version: 7, apply_enabled: 1 }]);
    h.close();
  });

  it('migration 0033: an existing job reads stale_ok null (not dismissed)', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0033'); // up to 0032
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into jobs(url, url_key, status, status_changed_at, created_at) values ('https://a.com/1', 'k', 'new', 1, 1)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select stale_ok from jobs').all()).toEqual([{ stale_ok: null }]);
    h.close();
  });

  it('migration 0036: existing prefs read kind pref, rule columns null, learn_rule_min 2, version kept', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0036'); // up to 0035
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into learn_runs(state, fresh, rated, weight, max_event_id, job_ids, sent_ids, started_at) values ('done', 0, 1, 1, 1, '[]', '[]', 1)").run();
    before.prepare("insert into learned_prefs(text, origin, state, created_at, updated_at) values ('p', 'learned', 'active', 1, 1)").run();
    before.prepare('insert into profile(id, version) values (1, 7)').run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select kind, jobs_json, block, block_why, user_on, lineage_id from learned_prefs').all()).toEqual([
      { kind: 'pref', jobs_json: null, block: null, block_why: null, user_on: null, lineage_id: null },
    ]);
    expect(h.sqlite.prepare('select max_status_event_id, dropped_json from learn_runs').all()).toEqual([{ max_status_event_id: null, dropped_json: null }]);
    expect(h.sqlite.prepare('select learn_rule_min, version from profile').all()).toEqual([{ learn_rule_min: 2, version: 7 }]);
    h.close();
  });

  it('fresh install reads apply_enabled 0', async () => {
    const h = await openDb(home);
    expect(h.sqlite.prepare('select apply_enabled from profile').pluck().all()).toEqual([0]);
    h.close();
  });

  it('an insert that omits auto_dismiss_below lands the frozen DDL default, 6', async () => {
    const h = await openDb(home);
    h.sqlite.prepare('insert into profile(id, version) values (2, 1)').run();
    expect(h.sqlite.prepare('select auto_dismiss_below from profile where id = 2').pluck().get()).toBe(6);
    h.close();
  });

  it('the journal is self-consistent: every tag has its file, and the timestamps only go forward', () => {
    const dir = resolve(__dirname, '../../drizzle');
    const j = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { when: number; tag: string }[] };
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    // Both directions: a tag with no file cannot be read, and a file with no tag is silently ignored by the migrator.
    expect(j.entries.map((e) => e.tag)).toEqual(files.map((f) => f.replace(/\.sql$/, '')));
    for (const [i, e] of j.entries.entries()) {
      expect(e.when, `${e.tag} is dated in the future`).toBeLessThanOrEqual(Date.now());
      if (i > 0) expect(e.when, `${e.tag} does not follow ${j.entries[i - 1].tag}`).toBeGreaterThan(j.entries[i - 1].when);
    }
  });

  it('fresh home: profile has the four LinkedIn state columns, all null', async () => {
    const h = await openDb(home);
    expect(h.sqlite.prepare('select linkedin_login, linkedin_login_at, linkedin_read_ok_at, linkedin_source from profile').all()).toEqual([
      { linkedin_login: null, linkedin_login_at: null, linkedin_read_ok_at: null, linkedin_source: null },
    ]);
    h.close();
  });

  it('an existing database upgrades to off at 6 and keeps its version', async () => {
    const real = resolve(__dirname, '../../drizzle');
    const old = join(home, 'old-migrations');
    cpSync(real, old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag <= '0002_zzz'); // before the auto-dismiss migration
    writeFileSync(jp, JSON.stringify(j));
    // openDb's profile insert names the new columns, so build the pre-migration file directly.
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('profile') where name like 'auto_dismiss%'").pluck().get()).toBe(0);
    before.prepare('insert into profile(id, version) values (1, 7)').run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select version, auto_dismiss_on, auto_dismiss_below from profile').all()).toEqual([
      { version: 7, auto_dismiss_on: 0, auto_dismiss_below: 6 },
    ]);
    h.close();
  });

  it('a 0019 database upgrades through 0020: the stored profile keeps its stop policy and reads review scope page', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0020'); // up to 0019: before apply_review_at
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('profile') where name = 'apply_review_at'").pluck().get()).toBe(0);
    before.prepare("insert into profile(id, version, apply_stop) values (1, 7, 'always')").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select version, apply_stop, apply_review_at from profile').all()).toEqual([{ version: 7, apply_stop: 'always', apply_review_at: 'page' }]);
    h.close();
  });

  it('chat_messages: role and outcome must agree, and the job must exist', async () => {
    const h = await openDb(home);
    h.sqlite.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    const ins = (role: string, outcome: string | null, job = 1) =>
      h.sqlite.prepare('insert into chat_messages(job_id,role,text,outcome,created_at) values (?,?,?,?,0)').run(job, role, 't', outcome);
    for (const [r, o] of [['assistant', null], ['user', 'done'], ['system', null], ['assistant', 'bogus']] as const) {
      expect(() => ins(r, o)).toThrow(/CHECK constraint failed/);
    }
    ins('user', null);
    for (const o of ['done', 'stopped', 'error']) ins('assistant', o);
    expect(() => ins('user', null, 9)).toThrow(/FOREIGN KEY/);
    h.close();
  });

  it('a 0020 database upgrades through 0021 and gains chat_messages', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0021'); // up to 0020: before chat
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(tables(before)).not.toContain('chat_messages');
    before.close();
    const h = await openDb(home);
    expect(tables(h.sqlite)).toContain('chat_messages');
    h.close();
  });

  it('a 0021 database (side chat) upgrades through 0022, gains mcp_servers and keeps its chat', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    // The pair this upgrade walks must be adjacent and in journal order; an end-relative slice would break on every new migration.
    const tags = j.entries.map((e: { tag: string }) => e.tag);
    expect(tags.slice(tags.indexOf('0021_chat'), tags.indexOf('0021_chat') + 2)).toEqual(['0021_chat', '0022_mcp_servers']);
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0022'); // up to 0021: before mcp_servers
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(tables(before)).toContain('chat_messages');
    expect(tables(before)).not.toContain('mcp_servers');
    before.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    before.prepare("insert into chat_messages(job_id,role,text,created_at) values (1,'user','hi',0)").run();
    before.close();
    const h = await openDb(home);
    expect(tables(h.sqlite)).toContain('mcp_servers');
    expect(h.sqlite.prepare('select text from chat_messages').pluck().all()).toEqual(['hi']);
    h.close();
  });

  it('migrations apply DB at 0022 and add nullable trace_json', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    // m1: dynamic pin - the journal's last entry must be the last .sql FILE in the drizzle dir (the 4-digit
    // padded names sort lexicographically = chronologically). A stray .sql with no journal entry is exactly
    // what drizzle ignores, and this survives the next migration without editing this test.
    const sqls = readdirSync(old).filter((f: string) => f.endsWith('.sql')).sort();
    const lastSql = sqls.at(-1);
    expect(lastSql).toBeDefined();
    expect((j.entries.at(-1) as { tag: string }).tag).toBe(lastSql?.replace(/\.sql$/, ''));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0023');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('chat_messages') where name = 'trace_json'").pluck().get()).toBe(0);
    before.prepare("insert into jobs(url,url_key,status,status_changed_at,created_at) values ('u','k','initialized',0,0)").run();
    before.prepare("insert into chat_messages(job_id,role,text,created_at) values (1,'user','hi',0)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare("select \"notnull\" from pragma_table_info('chat_messages') where name = 'trace_json'").pluck().get()).toBe(0);
    expect(h.sqlite.prepare('select text, trace_json from chat_messages').all()).toEqual([{ text: 'hi', trace_json: null }]);
    h.close();
  });

  it('a 0006 database with LinkedIn text upgrades through 0007: text kept, the four state columns null, shown as added with no login', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0007'); // up to 0006: before the LinkedIn state columns
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('profile') where name in ('linkedin_login', 'linkedin_login_at', 'linkedin_read_ok_at', 'linkedin_source')").pluck().get()).toBe(0);
    before.prepare("insert into profile(id, linkedin_text, linkedin_imported_at, resume_text, prefs_json, version) values (1, 'old linkedin text', 5000, 'resume', '{\"a\":1}', 7)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select linkedin_text, linkedin_imported_at, linkedin_login, linkedin_login_at, linkedin_read_ok_at, linkedin_source, resume_text, prefs_json, version from profile').all()).toEqual([
      { linkedin_text: 'old linkedin text', linkedin_imported_at: 5000, linkedin_login: null, linkedin_login_at: null, linkedin_read_ok_at: null, linkedin_source: null, resume_text: 'resume', prefs_json: '{"a":1}', version: 7 },
    ]);
    expect(new ProfileService(h, {} as PipelineService, home).linkedin()).toEqual({
      added: true,
      login: { state: 'none', at: null, readOkAt: null },
      profile: { chars: 'old linkedin text'.length, source: null, addedAt: 5000 },
    });
    h.close();
  });

  it('a 0025 database with a profile row upgrades through 0026: the Greenhouse columns are NULL, read as not added, and the row is kept', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0026');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('profile') where name like 'greenhouse%'").pluck().get()).toBe(0);
    before.prepare("insert into profile(id, linkedin_login, resume_text, prefs_json, version) values (1, 'ok', 'resume', '{}', 4)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select greenhouse_added, greenhouse_login, greenhouse_login_at, linkedin_login, resume_text, version from profile').all()).toEqual([
      { greenhouse_added: null, greenhouse_login: null, greenhouse_login_at: null, linkedin_login: 'ok', resume_text: 'resume', version: 4 },
    ]);
    expect(new ProfileService(h, {} as PipelineService, home).greenhouse()).toEqual({ added: false, login: { state: 'none', at: null } });
    h.close();
  });

  it('a 0007 database with old research runs upgrades through 0008: rows kept, intent and client_override null, a premigrate backup taken', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0008'); // up to 0007: before intent and client_override
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    expect(before.prepare("select count(*) from pragma_table_info('runs') where name = 'intent'").pluck().get()).toBe(0);
    before.prepare("insert into jobs(id, url, url_key, status, status_changed_at, created_at) values (1, 'https://a.com/j', 'a.com/j', 'ingested', 1, 1)").run();
    before.prepare(`insert into runs(job_id, kind, state, attempts, output_json, created_at, started_at, finished_at) values
      (1, 'read', 'done', 1, '{"companyName":"Acme"}', 1, 1, 2), (1, 'research', 'done', 1, '{"facts":[]}', 3, 3, 4)`).run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select kind, output_json, intent from runs order by id').all()).toEqual([
      { kind: 'read', output_json: '{"companyName":"Acme"}', intent: null },
      { kind: 'research', output_json: '{"facts":[]}', intent: null },
    ]);
    expect(h.sqlite.prepare('select id, client_override from jobs').all()).toEqual([{ id: 1, client_override: null }]);
    h.close();
    const pre = backups().filter((f) => f.startsWith('premigrate-'));
    expect(pre).toHaveLength(1);
    const b = new Database(join(home, 'backups', pre[0]), { readonly: true });
    expect(b.prepare("select count(*) from pragma_table_info('runs') where name = 'intent'").pluck().get()).toBe(0); // taken before 0008
    expect(b.prepare('select count(*) from runs').pluck().get()).toBe(2);
    b.close();
  });

  it('a 0008 database with old refresh notes upgrades through 0009: only notes that are exactly the refresh wording get the columns', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0009');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into jobs(id, url, url_key, status, status_changed_at, created_at) values (1, 'https://a.com/j', 'a.com/j', 'ingested', 1, 1)").run();
    const R = 'Auto-dismissed after a research refresh: fit score ';
    const rows: [string, string | null, string][] = [
      ['3.0/5', `${R}3.0 is below your line of 5.`, 'done'],
      ['10.0/10', `${R}10.0 is below your line of 10.`, 'done'],
      ['plain', 'Auto-dismissed: fit score 3.0 is below your line of 5.', 'done'],
      ['user', 'I am not interested', 'done'],
      ['null', null, 'done'],
      ['gave up', 'Auto-dismissed after a research refresh: I gave up.', 'done'],
      ['trailing', `${R}6.5 is below your line of 7. Not for me anyway.`, 'done'],
      ['prefixed', `Note: ${R}6.5 is below your line of 7.`, 'done'],
      ['one decimal short', `${R}3 is below your line of 5.`, 'done'],
      ['not done', `${R}3.0 is below your line of 5.`, 'ingested'],
      ['negative line', `${R}3.0 is below your line of -5.`, 'done'],
      ['line 11', `${R}3.0 is below your line of 11.`, 'done'],
    ];
    rows.forEach(([, note, to], i) => before.prepare("insert into status_events(job_id, from_status, to_status, note, at) values (1, 'ingested', ?, ?, ?)").run(to, note, i + 1));
    before.close();
    const h = await openDb(home);
    const got = h.sqlite.prepare('select note, refresh_score as s, refresh_below as b from status_events order by id').all() as { note: string | null; s: number | null; b: number | null }[];
    expect(got.map((r, i) => [rows[i][0], r.s, r.b])).toEqual([
      ['3.0/5', 3, 5], ['10.0/10', 10, 10], ['plain', null, null], ['user', null, null], ['null', null, null],
      ['gave up', null, null], ['trailing', null, null], ['prefixed', null, null], ['one decimal short', null, null], ['not done', null, null],
      ['negative line', null, null], ['line 11', null, null],
    ]);
    h.close();
  });

  it('a 0010 database with jobs upgrades through 0011: each existing job viewed at its created_at, a new insert stays null', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0011');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into jobs(url, url_key, status, status_changed_at, created_at) values ('https://a.com/j','a.com/j','ingested',1,1000), ('https://c.com/j','c.com/j','ingested',1,2000)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select id, viewed_at from jobs order by id').all()).toEqual([{ id: 1, viewed_at: 1000 }, { id: 2, viewed_at: 2000 }]);
    h.sqlite.prepare("insert into jobs(url, url_key, status, status_changed_at, created_at) values ('https://b.com/j','b.com/j','initialized',3,3)").run();
    expect(h.sqlite.prepare('select viewed_at from jobs where id = 3').pluck().get()).toBeNull();
    h.close();
    const again = await openDb(home);
    expect(again.sqlite.prepare('select id, viewed_at from jobs order by id').all()).toEqual([{ id: 1, viewed_at: 1000 }, { id: 2, viewed_at: 2000 }, { id: 3, viewed_at: null }]);
    again.close();
  });

  it('a 0011 database with a job upgrades through 0012: the row stays and by_hand is 0', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0012');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into jobs(url, url_key, status, status_changed_at, created_at) values ('https://a.com/j','a.com/j','ingested',1,1000)").run();
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select id, by_hand from jobs').all()).toEqual([{ id: 1, by_hand: 0 }]);
    h.close();
  });

  it('a 0013 database upgrades through 0014: only the exact plain auto-dismiss note and a refresh row get dismiss_score and dismiss_below', async () => {
    const old = join(home, 'old-migrations');
    cpSync(resolve(__dirname, '../../drizzle'), old, { recursive: true });
    const jp = join(old, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jp, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag < '0014');
    writeFileSync(jp, JSON.stringify(j));
    const before = new Database(join(home, 'jobs.sqlite'));
    migrate(drizzle(before), { migrationsFolder: old });
    before.prepare("insert into jobs(url, url_key, status, status_changed_at, created_at) values ('https://a.com/j','a.com/j','done',1,1000)").run();
    const note = 'Auto-dismissed: fit score 3.0 is below your line of 5.';
    const ins = before.prepare('insert into status_events(job_id, from_status, to_status, outcome, note, at, refresh_score, refresh_below) values (1, ?, ?, ?, ?, 1, ?, ?)');
    const rows: [string, string, string, string | null, number | null, number | null][] = [
      ['ingested', 'done', 'Abandoned', note, null, null], // 1: plain note
      ['ingested', 'done', 'Abandoned', null, 2.5, 5], // 2: refresh row
      ['ingested', 'done', 'Abandoned', 'Auto-dismissed: fit score high is below your line of five.', null, null],
      ['ingested', 'done', 'Abandoned', note + ' I agree.', null, null],
      ['ingested', 'done', 'Abandoned', note.toLowerCase(), null, null],
      ['ingested', 'done', 'Rejected', note, null, null],
      ['screening', 'done', 'Abandoned', note, null, null],
      ['ingested', 'done', 'Abandoned', 'Auto-dismissed: fit score 3.0 is below your line of 11.', null, null],
      // a score with a tenth and a two-digit score and line parse at their full width.
      ['ingested', 'done', 'Abandoned', 'Auto-dismissed: fit score 3.5 is below your line of 5.', null, null], // 9
      ['initialized', 'done', 'Abandoned', 'Auto-dismissed: fit score 10.0 is below your line of 10.', null, null], // 10
    ];
    for (const r of rows) ins.run(r[0], r[1], r[2], r[3], r[4], r[5]);
    before.close();
    const h = await openDb(home);
    expect(h.sqlite.prepare('select id, dismiss_score, dismiss_below from status_events order by id').all()).toEqual([
      { id: 1, dismiss_score: 3, dismiss_below: 5 }, { id: 2, dismiss_score: 2.5, dismiss_below: 5 },
      ...[3, 4, 5, 6, 7, 8].map((id) => ({ id, dismiss_score: null, dismiss_below: null })),
      { id: 9, dismiss_score: 3.5, dismiss_below: 5 }, { id: 10, dismiss_score: 10, dismiss_below: 10 },
    ]);
    h.close();
  });

  it('profile row is not reset on reopen', async () => {
    const h = await openDb(home);
    h.sqlite.prepare('update profile set version = 7').run();
    h.close();
    const h2 = await openDb(home);
    expect(h2.sqlite.prepare('select version from profile').pluck().get()).toBe(7);
    h2.close();
  });

  it('failed migrate rejects and leaves the file reopenable', async () => {
    (await openDb(home)).close();
    await expect(openDb(home, { migrationsFolder: join(home, 'nope') })).rejects.toThrow();
    (await openDb(home)).close();
  });
});

describe('pre-migration backups', () => {
  const premigrate = () => readdirSync(join(home, 'backups')).filter((f) => f.startsWith('premigrate-')).sort();
  /** A migrations folder with `n` one-table migrations (t0..t{n-1}). */
  const folder = (n: number) => {
    const dir = join(home, 'migrations');
    mkdirSync(join(dir, 'meta'), { recursive: true });
    const entries = Array.from({ length: n }, (_, i) => ({ idx: i, version: '6', when: 1_700_000_000_000 + i * 1000, tag: `000${i}_m`, breakpoints: true }));
    // profile is spelled out column by column because openDb's insert names every column of the schema (drizzle fills the ones `.values()` omits with null or the schema default), so a column added to schema.ts must be added here too.
    entries.forEach((e, i) => writeFileSync(join(dir, `${e.tag}.sql`), `CREATE TABLE t${i} (id integer);${i === 0 ? '\n--> statement-breakpoint\nCREATE TABLE profile (id integer PRIMARY KEY NOT NULL, linkedin_text text, linkedin_imported_at integer, linkedin_login text, linkedin_login_at integer, linkedin_read_ok_at integer, linkedin_source text, resume_file text, resume_text text, prefs_json text DEFAULT \'{}\' NOT NULL, version integer DEFAULT 1 NOT NULL, auto_dismiss_on integer DEFAULT false NOT NULL, auto_dismiss_below integer DEFAULT 5 NOT NULL, home_city text, use_learned integer DEFAULT true NOT NULL, apply_json text DEFAULT \'{}\' NOT NULL, apply_stop text DEFAULT \'unsure\' NOT NULL, apply_review_at text DEFAULT \'page\' NOT NULL, apply_keep_open_min integer DEFAULT 10 NOT NULL, apply_paused integer DEFAULT false NOT NULL, linkedin_name text, greenhouse_added integer, greenhouse_login text, greenhouse_login_at integer, score_weights text, dup_auto_on integer DEFAULT true NOT NULL, dup_auto_min integer DEFAULT 85 NOT NULL, apply_enabled integer DEFAULT false NOT NULL, auto_dismiss_quiet integer DEFAULT false NOT NULL, tool_calls integer DEFAULT 8 NOT NULL, learn_rule_min integer DEFAULT 2 NOT NULL, closed_every_hours integer DEFAULT 24, closed_seen_at integer, last_check_json text);' : ''}`));
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'sqlite', entries }));
    return dir;
  };
  const boot = async (n: number) => (await openDb(home, { migrationsFolder: folder(n) })).close();
  const hasTable = (file: string, t: string) => {
    const b = new Database(join(home, 'backups', file), { readonly: true });
    try {
      return tables(b).includes(t);
    } finally {
      b.close();
    }
  };

  it('a pending migration gets its own premigrate backup that survives the 5-file boot rotation; only the newest 3 are kept', async () => {
    await boot(1); // fresh: nothing to back up
    expect(premigrate()).toEqual([]);
    for (const n of [2, 3, 4, 5]) await boot(n); // four boots, each with one pending migration
    for (let i = 0; i < 6; i++) await boot(5); // six plain boots: no pending migration
    const pm = premigrate();
    expect(pm).toHaveLength(3);
    // The newest three were taken before migrations m2, m3, m4 ran (m1 was taken first and pruned).
    expect(pm.map((f) => [hasTable(f, 't1'), hasTable(f, 't2'), hasTable(f, 't3'), hasTable(f, 't4')])).toEqual([
      [true, false, false, false],
      [true, true, false, false],
      [true, true, true, false],
    ]);
    // The ordinary rotation still keeps exactly 5, and never counts the premigrate files.
    expect(readdirSync(join(home, 'backups')).filter((f) => /^jobs-.+\.sqlite$/.test(f))).toHaveLength(5);
  });

  it('no pending migration, no premigrate backup', async () => {
    await boot(2);
    await boot(2);
    await boot(2);
    expect(premigrate()).toEqual([]);
  });

  const jobsBackups = () => readdirSync(join(home, 'backups')).filter((f) => f.startsWith('jobs-'));
  /** folder(n) plus a last migration whose SQL fails. */
  const failingFolder = (n: number) => {
    const dir = folder(n);
    const j = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8'));
    j.entries.push({ idx: n, version: '6', when: 1_700_000_000_000 + n * 1000, tag: `000${n}_bad`, breakpoints: true });
    writeFileSync(join(dir, `000${n}_bad.sql`), 'ALTER TABLE nope ADD x int;');
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(j));
    return dir;
  };

  it('refuseNewer: a database ahead of the build is refused before any backup; without it the server still opens it', async () => {
    await boot(3);
    const before = backups();
    const old = folder(2); // journal missing the last entry
    await expect(openDb(home, { migrationsFolder: old, refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp);
    expect(backups()).toEqual(before);
    (await openDb(home, { migrationsFolder: old })).close();
    expect(backups().length).toBe(before.length + 1);
  });

  it('refuseNewer: an equal or older database opens', async () => {
    await boot(2);
    (await openDb(home, { migrationsFolder: folder(3), refuseNewer: true })).close();
    (await openDb(home, { migrationsFolder: folder(3), refuseNewer: true })).close();
  });

  it('skipBootBackup: no jobs-* file on an existing database', async () => {
    await boot(2);
    const before = jobsBackups();
    (await openDb(home, { migrationsFolder: folder(2), skipBootBackup: true })).close();
    expect(jobsBackups()).toEqual(before);
  });

  it('a failing migration rejects MigrationFailed (cause kept); unchanged data keeps one premigrate, changed data gets its own; older ones stay', async () => {
    await boot(1);
    await boot(2); // premigrate-<m0>
    const older = premigrate();
    expect(older).toHaveLength(1);
    const fail = async () => {
      const err = await openDb(home, { migrationsFolder: failingFolder(2) }).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationFailed);
      expect((err as MigrationFailed).cause).toBeInstanceOf(Error);
    };
    const mine = () => premigrate().filter((f) => f.startsWith('premigrate-1700000001000-'));
    await fail();
    await fail();
    expect(mine()).toHaveLength(1); // unchanged data: the retry's copy was byte-identical and dropped
    // A newer premigrate for another applied state must not be the comparison target.
    writeFileSync(join(home, 'backups', 'premigrate-1800000000000-2099-01-01T00-00-00.000Z.sqlite'), 'x');
    await fail();
    expect(mine()).toHaveLength(1);
    rmSync(join(home, 'backups', 'premigrate-1800000000000-2099-01-01T00-00-00.000Z.sqlite'));
    // The friend runs the old build again and changes data, then the update fails again.
    const s = new Database(join(home, 'jobs.sqlite'));
    s.prepare('insert into t0 (id) values (42)').run();
    s.close();
    await fail();
    await fail();
    expect(mine()).toHaveLength(2);
    expect(premigrate()).toContain(older[0]);
    expect(premigrate()).toHaveLength(3);
    const rows = mine().map((f) => {
      const b = new Database(join(home, 'backups', f), { readonly: true });
      try {
        return b.prepare('select count(*) from t0').pluck().get();
      } finally {
        b.close();
      }
    });
    expect(rows).toEqual([0, 1]);
    (await openDb(home, { migrationsFolder: folder(2) })).close();
  });

  it('prune orders old-style names by their full timestamp across New Year', async () => {
    await boot(1);
    const names = ['premigrate-2020-12-30T10-00-00.000Z.sqlite', 'premigrate-2021-01-02T10-00-00.000Z.sqlite', 'premigrate-2021-01-03T10-00-00.000Z.sqlite'];
    for (const n of names) writeFileSync(join(home, 'backups', n), '');
    await boot(2); // new premigrate: 4 > keep 3, so exactly the oldest goes
    expect(premigrate().filter((f) => names.includes(f))).toEqual(names.slice(1));
    expect(premigrate()).toHaveLength(3);
  });

  it('skipBootBackup with the full five jobs-* backups already there rotates none out (a restart adds nothing, so removes nothing)', async () => {
    await boot(2);
    for (let i = 0; i < 6; i++) await boot(2); // the boot rotation settles at exactly 5
    const before = jobsBackups();
    expect(before).toHaveLength(5);
    (await openDb(home, { migrationsFolder: folder(2), skipBootBackup: true })).close();
    expect(jobsBackups()).toEqual(before);
  });

  it('prune orders mixed old-style and new-style premigrate names by their stamp, not by the whole name', async () => {
    await boot(1);
    const oldest = 'premigrate-2025-01-01T10-00-00.000Z.sqlite'; // before the applied-state prefix existed
    const middle = 'premigrate-1600000000000-2025-01-15T10-00-00.000Z.sqlite'; // sorts first by name, second by stamp
    const newest = 'premigrate-2025-02-01T10-00-00.000Z.sqlite';
    for (const n of [oldest, middle, newest]) writeFileSync(join(home, 'backups', n), '');
    await boot(2); // a fourth premigrate: exactly the oldest by stamp goes
    expect(premigrate().filter((f) => [oldest, middle, newest].includes(f))).toEqual([middle, newest]);
  });

  it('a refused newer database is closed again: no WAL or shared-memory file is left open behind it', async () => {
    await boot(3);
    await expect(openDb(home, { migrationsFolder: folder(2), refuseNewer: true })).rejects.toBeInstanceOf(DbNewerThanApp);
    expect(existsSync(join(home, 'jobs.sqlite-wal'))).toBe(false);
    expect(existsSync(join(home, 'jobs.sqlite-shm'))).toBe(false);
  });

  it('skipBootBackup still takes the premigrate backup', async () => {
    await boot(1);
    (await openDb(home, { migrationsFolder: folder(2), skipBootBackup: true })).close();
    expect(premigrate()).toHaveLength(1);
  });

  it('a restart whose stamp collides keeps the rollback copy of the data it replaced', async () => {
    (await openDb(home)).close(); // real schema, so a profile row exists
    const dir = join(home, 'migrations');
    mkdirSync(join(dir, 'meta'), { recursive: true });
    // a journal entry newer than anything applied: every restart sees a pending migration, and migrate is stubbed
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'sqlite', entries: [{ idx: 0, version: '6', when: 4_000_000_000_000, tag: '0000_m', breakpoints: true }] }));
    const noop = (() => undefined) as unknown as typeof migrate;
    const restart = async () => (await openDb(home, { migrationsFolder: dir, migrate: noop, skipBootBackup: true })).close();
    const prefsOf = (f: string) => {
      const b = new Database(join(home, 'backups', f), { readonly: true });
      try {
        return b.prepare('select prefs_json from profile where id = 1').pluck().get();
      } finally {
        b.close();
      }
    };
    // A clock stuck at one stamp pins `t` on every restart: skipBootBackup writes no jobs-* file, so nothing else
    // moves the stamp forward and both restarts would compute the same premigrate name.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    let before: unknown;
    try {
      await restart(); // boot A: the rollback copy of the data as it stood
      const d = new Database(join(home, 'jobs.sqlite'));
      before = d.prepare('select prefs_json from profile where id = 1').pluck().get();
      d.prepare('update profile set prefs_json = ? where id = 1').run('{"n":1}'); // data changed between restarts
      d.close();
      await restart(); // boot B
    } finally {
      vi.restoreAllMocks();
    }
    const pm = premigrate();
    expect(pm.map(prefsOf), `premigrate files: ${JSON.stringify(pm)}`).toEqual([before, '{"n":1}']);
  });
});


describe('boot rotation only owns the backups it writes', () => {
  const FOREIGN = [
    'jobs-pre-4d8e930dc-20261213T120502.sqlite',
    'jobs-pre-7c5618485-20261212T090013.sqlite',
    'jobs-pre-c9714400-20261202T210623.sqlite',
    'jobs-20261211-231307-pre-ea9fdadc1.sqlite',
    'jobs-20261211-120906-pre-dbe6848b.sqlite',
    'jobs-pre-0aaaaaaa-20261214T010101.sqlite',
    'jobs- spaced name.sqlite',
    'jobs-$HOME-$(x).sqlite',
    'jobs--rf-leading-dash.sqlite',
    'jobs-2026-12-11T10-00-00.000Z.sqlite.bak',
    'jobs-2026-12-11T10-00-00.000Z.sqlite-wal',
    'jobs-2026-12-11T10-00-00.000Z.sqlite-shm',
    'jobs-pre-abc.sqlite-wal',
    'premigrate-pre-abc-20261211T000000.sqlite',
    'premigrate-hand-made.sqlite',
  ];
  const own = (i: number, year = 2001) => `jobs-${year}-01-${String(i + 1).padStart(2, '0')}T00-00-00.000Z.sqlite`;
  const put = (names: string[]) => names.forEach((f) => writeFileSync(join(home, 'backups', f), ''));
  const all = () => readdirSync(join(home, 'backups')).sort();
  const ownNow = () => all().filter((f) => /^jobs-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/.test(f));

  it('foreign files survive; the fresh backup exists; own backups are trimmed to 5 by time', async () => {
    (await openDb(home)).close();
    const mine = Array.from({ length: 7 }, (_, i) => own(i));
    put(FOREIGN);
    put(mine);
    (await openDb(home)).close();
    expect(all().filter((f) => FOREIGN.includes(f))).toEqual([...FOREIGN].sort());
    const o = ownNow();
    expect(o).toHaveLength(5);
    expect(o.slice(0, 4)).toEqual(mine.slice(3)); // the 3 oldest own backups went
    expect(mine).not.toContain(o[4]);
    expect(statSync(join(home, 'backups', o[4])).size).toBeGreaterThan(0);
  });

  it('with only foreign backups the boot backup is still kept', async () => {
    (await openDb(home)).close();
    put(FOREIGN);
    (await openDb(home)).close();
    expect(ownNow()).toHaveLength(1);
    expect(all().filter((f) => FOREIGN.includes(f))).toHaveLength(FOREIGN.length);
  });

  it('the last-backup time ignores foreign names: a future own backup still wins over a foreign name sorting after it', async () => {
    (await openDb(home)).close();
    put([own(0, 2999), 'jobs-pre-zzzz-20991231T235959.sqlite', 'jobs-zzzz.sqlite']);
    (await openDb(home)).close();
    const o = ownNow();
    expect(o).toHaveLength(2);
    expect(o[1] > own(0, 2999)).toBe(true); // fresh name is after the newest OWN backup
  });

  it('premigrate pruning leaves foreign premigrate-* names alone', async () => {
    (await openDb(home)).close(); // real schema
    const dir = join(home, 'migrations');
    mkdirSync(join(dir, 'meta'), { recursive: true });
    // a journal entry newer than anything applied: every boot sees a pending migration (migrate is stubbed)
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'sqlite', entries: [{ idx: 0, version: '6', when: 4_000_000_000_000, tag: '0000_m', breakpoints: true }] }));
    const foreign = ['premigrate-aaa.sqlite', 'premigrate-hand-made.sqlite', 'premigrate-2001-01-01T00-00-00.000Z.sqlite.keep'];
    put(foreign);
    const noop = (() => undefined) as unknown as typeof migrate;
    for (let i = 0; i < 5; i++) {
      // changed data each boot: byte-identical retries are deduped, not rotated
      (await openDb(home, { migrationsFolder: dir, migrate: noop })).close();
      const d = new Database(join(home, 'jobs.sqlite'));
      d.prepare('update profile set prefs_json = ? where id = 1').run(JSON.stringify({ n: i }));
      d.close();
    }
    const mine = all().filter((f) => /^premigrate-(\d+-)?\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/.test(f));
    expect(mine).toHaveLength(3);
    expect(all()).toEqual(expect.arrayContaining(foreign));
  });

  it('one undeletable own backup does not stop the others from being pruned', async () => {
    (await openDb(home)).close();
    mkdirSync(join(home, 'backups', own(0))); // a directory: unlink fails
    put([1, 2, 3, 4, 5, 6].map((i) => own(i)));
    put(FOREIGN);
    (await openDb(home)).close();
    const o = ownNow();
    expect(o).toContain(own(0)); // stuck, logged
    expect(o).not.toContain(own(1));
    expect(o).not.toContain(own(2));
    expect(o).toContain(own(3)); // 3 oldest of 8 are 0 (stuck), 1, 2
    expect(o).toHaveLength(6);
    expect(all().filter((f) => FOREIGN.includes(f))).toHaveLength(FOREIGN.length);
  });
});
