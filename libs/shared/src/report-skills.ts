import { z } from 'zod';
import { EditChange, SkillKind, skillKey } from './skill-match';

/** Skills the user's own reports show: read from a report's own line, or from the AI's reply. */

/** The names as they are stored: a trailing bracket and full stops go, what cannot be a skill is dropped, one per `skillKey`, at most 60. */
export function cleanNames(names: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of names) {
    // Dropped as it came: removing a bracket first would hide a redaction mark inside it.
    // The length first: the patterns below are quadratic on a huge one.
    if (raw.length > 200 || /[<>]|\[hidden\]|@.*\./i.test(raw)) continue;
    const name = raw.trim().replace(/\s*\([^()]*\)\.*$/, '').replace(/[\s.]+$/, '');
    const key = skillKey(name);
    if (key && name.length <= 80 && !byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()].slice(0, 60);
}

/** Split on the commas outside brackets; on every comma where a bracket is not closed. */
function splitNames(line: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '(' || line[i] === '[') depth++;
    else if (line[i] === ')' || line[i] === ']') depth = Math.max(0, depth - 1);
    else if (line[i] === ',' && !depth) {
      parts.push(line.slice(from, i));
      from = i + 1;
    }
  }
  return depth ? line.split(',') : [...parts, line.slice(from)];
}

/** The rows of a Markdown text that are outside every code fence, a list row's too; a byte order mark is no part of them. */
export function proseRows(text: string): string[] {
  let fence = '';
  let indent = 0; // how far in the closing fence may stand
  const rows: string[] = [];
  for (const row of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const [, lead = '', mark, info = ''] = /^( *(?:(?:[-*+]|\d{1,9}[.)]) +)?)(`{3,}|~{3,})([^]*)$/.exec(row) ?? [];
    const inList = /\S/.test(lead);
    if (fence) {
      if (mark?.startsWith(fence) && !inList && lead.length <= indent && !info.trim()) fence = '';
    } else if (mark && (inList || lead.length <= 3) && !(mark[0] === '`' && info.includes('`'))) {
      fence = mark;
      indent = inList ? lead.length + 3 : 3;
    } else rows.push(row);
  }
  return rows;
}

/** A report's last `Skills used:` line outside a code fence; null when it has none. */
export function parseSkillsLine(text: string): string[] | null {
  let line: string | null = null;
  for (const row of proseRows(text)) line = /^Skills used:[ \t]*(\S.*)$/.exec(row)?.[1] ?? line;
  if (line === null) return null;
  return /^none\.?$/i.test(line.trim()) ? [] : cleanNames(splitNames(line));
}

const keys = (names: string) => new Set(names.split(',').map(skillKey));
const KNOWN: [SkillKind, Set<string>][] = [
  ['language', keys('TypeScript,JavaScript,Python,Java,Go,Rust,C,C++,C#,PHP,Ruby,Kotlin,Swift,Scala,SQL,HTML,CSS,Bash,Shell,Dart,Elixir,R')],
  ['framework', keys('React,React Native,Angular,Vue,Svelte,Next.js,Nuxt,Node.js,NestJS,Express,Fastify,Django,Flask,FastAPI,Rails,Ruby on Rails,Laravel,Spring,Spring Boot,.NET,ASP.NET,Flutter,Tailwind CSS,PyTorch,TensorFlow')],
  ['database', keys('PostgreSQL,Postgres,MySQL,MariaDB,SQLite,SQL Server,Oracle,MongoDB,Redis,Elasticsearch,OpenSearch,DynamoDB,Cassandra,ClickHouse,Snowflake,BigQuery,Redshift,Neo4j')],
];

/** The kind of a skill no AI has named one for. It only sorts the page: the score does not use it. */
// ponytail: short lists of well-known names; anything else is a tool, and the pencil in My skills changes it.
export function guessKind(name: string): SkillKind {
  const key = skillKey(name);
  const known = KNOWN.find(([, names]) => names.has(key));
  if (known) return known[0];
  if (/^(aws|amazon|azure|gcp|google cloud|cloudflare)\b/.test(key)) return 'cloud';
  if (/\b(testing|design|review|development|engineering|integration|delivery|deployment|debugging|refactoring|modell?ing|optimi[sz]ation|observability|monitoring|automation|agile|scrum|tdd|ci\/cd)\b/.test(key)) return 'practice';
  return 'tool';
}

export const ReportSkillsCall = z.object({
  skills: z.array(
    z.object({
      report: z.string(),
      name: z.string(),
      kind: SkillKind,
      use: z.enum(['worked', 'named']),
      evidence: z.string(),
    }),
  ),
});
export type ReportSkillsCall = z.infer<typeof ReportSkillsCall>;

/** The API's replies and requests. */
export type ReportSkillsStatus = {
  state: 'idle' | 'running' | 'stopped' | 'failed' | 'done';
  error: string | null;
  readAt: string | null;
  folders: { key: string; name: string; files: number; on: boolean }[];
  total: number;
  read: number;
  fresh: number;
  needAi: number;
  minutes: number;
  /** The ticked files that could not be read, and have not changed since. */
  failed: number;
};
export type FoundSkill = {
  name: string;
  kind: SkillKind;
  answer: 'yes' | 'no' | null;
  reports: { n: number; newest: { title: string; folder: string; day: string }[] };
  jobs: { n: number; names: string[] };
};
export const ReportFolderPatch = z.strictObject({ key: z.string(), on: z.boolean() });
export type ReportFolderPatch = z.infer<typeof ReportFolderPatch>;
export const ReportAnswer = z.strictObject({
  name: z.string().trim().min(1).max(80),
  answer: z.enum(['yes', 'no']).nullable(),
  edit: EditChange.optional(),
});
export type ReportAnswer = z.infer<typeof ReportAnswer>;
