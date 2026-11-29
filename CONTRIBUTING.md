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

## Before you push

Run the full gate. Everything must be green:

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```

Unit tests use Vitest; end-to-end tests use Playwright on your installed Chrome, each run with a fresh data home and the fake AI and reader.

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
