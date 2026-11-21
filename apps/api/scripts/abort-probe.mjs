// Live probe (real Claude call): aborting a research call must not leave a claude child behind.
// Run from the repo root with the built-in TS loader: node apps/api/scripts/abort-probe.mjs
import { generateText } from 'ai';
import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const cwd = mkdtempSync(`${tmpdir()}/jh-probe-`);
const children = () => {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  } catch {
    return []; // pgrep exits 1 on no match
  }
};
class Superseded extends Error {}

const ac = new AbortController();
const model = createClaudeCode()('sonnet', {
  tools: ['WebSearch', 'WebFetch'], cwd, permissionMode: 'bypassPermissions', maxTurns: 12,
});
const call = generateText({
  model, maxRetries: 0, abortSignal: ac.signal,
  prompt: 'Research the company Stripe in depth with web search: size, funding, sentiment, interview process, news. Be thorough.',
}).catch((e) => e);

await new Promise((r) => setTimeout(r, 5000));
console.log('children before abort:', children().length);
const reason = new Superseded('Superseded');
ac.abort(reason);
const err = await call;
console.log('call rejected with the abort reason:', err === reason);
let left = children();
for (let i = 0; i < 30 && left.length; i++) {
  await new Promise((r) => setTimeout(r, 100));
  left = children();
}
console.log('child exited:', left.length === 0);
rmSync(cwd, { recursive: true, force: true });
process.exit(left.length === 0 ? 0 : 1);
