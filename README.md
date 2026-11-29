# Job hunt tracker

A local, single-user tracker for job applications. Paste job links and it reads each post, researches the company, scores the fit against your profile, and keeps the jobs on an Inbox and a Kanban board. Everything stays on your machine.

## Prerequisites

Node 26, pnpm 12 (`corepack enable`), the Claude Code CLI (logged in), and Google Chrome.

## Set up and run locally

```sh
git clone git@github.com:longtngo/job-hunt.git
cd job-hunt
pnpm install
pnpm dev            # API on http://127.0.0.1:3333, web on http://localhost:4200
```

Or run each on its own: `pnpm nx serve api` and `pnpm nx serve web`. Data lives in `~/.job-hunt` (SQLite plus uploads). Migrations run when the API starts, and a backup is taken first.

To try changes without touching your real data, point the API at a throwaway home and use the fake AI and reader:

```sh
JOB_HUNT_HOME=$(mktemp -d) JOB_HUNT_AI=fake JOB_HUNT_READER=fake pnpm nx serve api
```

Working on it: see [CONTRIBUTING.md](CONTRIBUTING.md).

## First steps

Open the profile menu (top right), then Profile & settings, upload your resume, and set your preferences. Optionally add LinkedIn under the profile menu, then Integrations: log in to LinkedIn inside the app, and give your profile by reading it from there, uploading LinkedIn's PDF (on your profile: More, then Save to PDF), or pasting the text. Then add job links.

Upgrading: an existing home starts with LinkedIn at "No login", even if it already has your LinkedIn text. Open the profile menu (top right), then Integrations, and click Log in once.

## Environment

| Variable | Meaning |
| --- | --- |
| `JOB_HUNT_HOME` | Data directory. Default `~/.job-hunt`. |
| `PORT` | API port. Default 3333. |
| `API_PORT` | Web dev server only: the API port its `/api` proxy targets. Default 3333. Set it to match `PORT`. |
| `JOB_HUNT_AI=fake` | Canned AI output. Needs `JOB_HUNT_HOME`. Any other value is refused at start. |
| `JOB_HUNT_READER=fake` | Canned page reader. Needs `JOB_HUNT_HOME`. LinkedIn's browser still starts but cannot reach the network (it resolves no host). Any other value is refused at start. |

Scripts that call the API directly: the Host must be `127.0.0.1:<PORT>` or `localhost:<PORT>`, and every write (POST, PUT, PATCH, DELETE) needs the header `x-job-hunt: 1`, for example `curl -X POST -H 'x-job-hunt: 1' http://127.0.0.1:3333/api/...`.

## Tests

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```
