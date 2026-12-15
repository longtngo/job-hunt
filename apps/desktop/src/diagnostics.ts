import { redactHome } from './logs';

const LINES = 200;
const tail = (log: string) => log.replace(/\n$/, '').split('\n').slice(-LINES).join('\n');

/** The text "Copy diagnostics" puts on the clipboard: versions, the health answer, the last 200 lines of each log, home replaced by `~`. */
export function buildDiagnostics(input: { version: string; os: string; health: unknown; shellLog: string; apiLog: string; home: string }): string {
  const text = [
    `job-hunt ${input.version} ${input.os}`,
    `health ${JSON.stringify(input.health ?? null)}`,
    '--- shell.log', tail(input.shellLog),
    '--- api.log', tail(input.apiLog),
  ].join('\n');
  return redactHome(text, input.home);
}
