# Contributing

## Work on a branch

```sh
git switch main && git pull
git switch -c fix/short-name
```

Running a second copy at the same time (another worktree)? Give it its own ports so it does not clash with the first:

```sh
PORT=3334 pnpm nx serve api
API_PORT=3334 pnpm nx serve web --port 4201
E2E_API_PORT=3391 E2E_WEB_PORT=4291 pnpm nx e2e web-e2e
```

## Database changes

Edit `apps/api/src/db/schema.ts`, then generate a migration and commit it with the change:

```sh
cd apps/api && npx drizzle-kit generate --name short_name
```

## Checks on every commit

Turn them on once per clone (its worktrees are covered): `git config core.hooksPath .githooks`.

A commit is refused for: lint errors, a changed migration that your branch got from `main`, a broken migration journal, a schema change without its migration, missing `node_modules` when code needs checking, or something staged while the checks ran.

Only reported: fewer tests or assertions, a weaker assertion, an export nothing uses.

Git does not run them on a rebase, cherry-pick, revert or clean merge. To commit anyway: `git commit --no-verify`, and say why in the message.

## Before you push

Commit, then run the full gate:

```sh
node scripts/gate.mjs
```

It takes about 25 minutes and needs about 8 GB of memory and 12 cores. It ends with `GATE GREEN`, or names what is red; its logs are in `dist/gate`. Look into every red before you run it again. The browser tests run in shards, each with its own API, data home and ports (3601 to 3604 and 4601 to 4604). To even the shards out again after adding slow specs, pass the logs of a green run: `node scripts/gate.mjs --timings dist/gate/<run>/shard1.log --timings ...`.

On a smaller machine, run the same suites one after another, in about an hour:

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```

Unit tests use Vitest; end-to-end tests use Playwright on your installed Chrome, each run with a fresh data home and the fake AI and reader.

After bumping `ai-sdk-provider-claude-code`, `@anthropic-ai/claude-agent-sdk` or the Claude CLI, run the chat MCP probe: `JH_CLI_PROBE=1 TMPDIR=<scratch> pnpm nx test api -- src/ai/test/chat-mcp.probe.spec.ts --maxWorkers=1`.

## The website

The public page at <https://longtngo.github.io/job-hunt/> is in `site/public`: plain files, no build step. Check it with `node --test site/site.spec.mjs`.

Its pictures show the real app with made-up data. To retake them after the app changes, run `node site/shots/capture.mjs`, then look at every picture before committing. If a picture changed shape, the check fails until its `width` and `height` in `index.html` match the new file, and its description may need new words.

A push to `main` that changes `site/public` publishes the site (`.github/workflows/site.yml`).

To undo a change, revert the commit. To take the site down, turn Pages off in the repository settings.

## Push and open a pull request

Commit messages follow Conventional Commits (`feat:`, `fix:`, `test:`, ...).

```sh
git push -u origin fix/short-name
gh pr create --base main --fill
```

Pull requests are squash-merged into `main`. If `main` moved, rebase and run the gate again before merging:

```sh
git fetch origin && git rebase origin/main
```
