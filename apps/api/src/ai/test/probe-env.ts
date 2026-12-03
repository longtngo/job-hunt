// Shared by the opt-in real-CLI probes: the CLI inherits process.env, so every provider/credential variable is removed
// (a deny-list of prefixes: whatever else is set still reaches it) and put back on restore.
const SCRUB =
  /^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_|GCLOUD|CLOUD_ML_|VERTEX|BEDROCK)/i;
export const DUMMY_KEY = 'sk-ant-probe-fake';

/** Removes every matching variable, then sets `set`. Returns the function that puts the original environment back. */
export function scrubEnv(set: Record<string, string>): () => void {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(process.env))
    if (SCRUB.test(k)) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  for (const k of Object.keys(set)) saved[k] ??= process.env[k];
  Object.assign(process.env, set);
  return () => {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  };
}
