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

## Apply for me

In the Inbox, press Apply for me on a job (or select several): an agent fills and submits the application in its own Chrome, one job at a time, and the Applying tab shows each run live. It runs in a second Chrome profile, `apply-profile` under `JOB_HUNT_HOME`, kept apart from the LinkedIn login; it never touches that one. You can take control, answer its questions, and review a page before it is sent. On Ashby-hosted forms the answers and the resume are saved to Ashby as a draft as they are filled, before the agent or you press the final submit; the application itself is sent only by that submit. Settings, Apply for me sets when it stops and how long a stopped page stays open.

## AI tools (MCP)

Settings, AI tools lets essay drafts and the Side chat draw on your own reports. Each server is ticked per feature there; the Side chat can also search the web. Install `reports-mcp` 0.2.1 or later (source: `/home/long/src/personal/reports-mcp`) on the service's PATH, then add it in Settings, AI tools.

## Environment

| Variable | Meaning |
| --- | --- |
| `JOB_HUNT_HOME` | Data directory. Default `~/.job-hunt`. |
| `PORT` | API port. Default 3333. |
| `API_PORT` | Web dev server only: the API port its `/api` proxy targets. Default 3333. Set it to match `PORT`. |
| `JOB_HUNT_ALLOW_CUSTOM_MCP` | Unset is off. Set it to `1` to allow custom MCP servers in Settings, AI tools, and report folders other than `~/reports`. |
| `JOB_HUNT_AI=fake` | Canned AI output. Needs `JOB_HUNT_HOME`. Any other value is refused at start. |
| `JOB_HUNT_READER=fake` | Canned page reader. Needs `JOB_HUNT_HOME`. LinkedIn's browser and the Apply for me browser still start but cannot reach the network (they resolve no host), except that the Apply for me browser still reaches loopback (`127.0.0.1`) for a local test page. Any other value is refused at start. |

Scripts that call the API directly: the Host must be `127.0.0.1:<PORT>` or `localhost:<PORT>`, and every write (POST, PUT, PATCH, DELETE) needs the header `x-job-hunt: 1`, for example `curl -X POST -H 'x-job-hunt: 1' http://127.0.0.1:3333/api/...`.

## Tests

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```
