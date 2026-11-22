# Job hunt tracker

A local, single-user tracker for job applications. Paste job links and it reads each post, researches the company, scores the fit against your profile, and keeps the jobs on an Inbox and a Kanban board. Everything stays on your machine.

## Prerequisites

Node 26, pnpm, the Claude Code CLI (logged in), and Google Chrome.

## Run

```sh
pnpm install
pnpm nx serve api   # http://127.0.0.1:3333
pnpm nx serve web   # http://localhost:4200
```

## First steps

Open the Profile tab, upload your resume, and set your preferences. Optionally add your LinkedIn profile (on LinkedIn: More, then Save to PDF; upload it, or paste the text). Then add job links.

## Environment

| Variable | Meaning |
| --- | --- |
| `JOB_HUNT_HOME` | Data directory. Default `~/.job-hunt`. |
| `PORT` | API port. Default 3333. |
| `API_PORT` | Web dev server only: the API port its `/api` proxy targets. Default 3333. Set it to match `PORT`. |
| `JOB_HUNT_AI=fake` | Canned AI output. Needs `JOB_HUNT_HOME`. Any other value is refused at start. |
| `JOB_HUNT_READER=fake` | Canned page reader. Needs `JOB_HUNT_HOME`. Any other value is refused at start. |

## Tests

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```
