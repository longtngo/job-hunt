# Job hunt tracker

A local, single-user tracker for job applications. Paste job links and it reads each post, researches the company, scores the fit against your profile, and keeps the jobs on an Inbox and a Kanban board. Your jobs are saved on your own computer. What each step needs goes to Claude, and the app also contacts job sites and the web.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/inbox-dark.webp">
  <img src="site/public/img/inbox-light.webp" alt="Inbox: jobs in order of fit, with the best one open">
</picture>

**Quick tour:** <https://longtngo.github.io/job-hunt/>

## What it does

The pictures show the real app with made-up jobs and people.

**Finds jobs.** Save a search and it looks for you, or paste your own links. It says why it skipped the rest.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/search-dark.webp">
  <img src="site/public/img/search-light.webp" alt="A search run: three jobs added, five links skipped" width="640">
</picture>

**Scores the fit.** It checks your skills against each post. If it got one wrong, you fix it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/skills-dark.webp">
  <img src="site/public/img/skills-light.webp" alt="Skills in the post: you have 10, and Kafka is missing" width="640">
</picture>

**Looks into the company.** Culture, stability and pay, with links to its sources.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/company-dark.webp">
  <img src="site/public/img/company-light.webp" alt="Company summary, and the posted pay beside three outside figures" width="640">
</picture>

**Fills in the application (beta, off until you turn it on).** It lists every answer and where it came from.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/form-dark.webp">
  <img src="site/public/img/form-light.webp" alt="Every answer in an application and where it came from" width="640">
</picture>

**Fills a form you have open.** The Chrome extension fills your details, your resume and drafted answers into an application page in your own browser, and asks before the first fill on each site, in Chrome's own popup and never inside the page. It never sends the form, never gives voluntary questions to the AI (it knows them by their wording) unless you turn on "Fill these questions for me" in Settings and never guesses pay. It works with the web app only for now. A page that sends itself some time after a change will do so with our answers in it, Reset also removes text a password manager put over ours, and it cannot take back a Yes/No button pair or a radio button that had no choice before. A dishonest company page around the form can trick a click into marking an answer checked; it cannot send the form or read the answers. See [the extension's README](apps/extension/README.md#fill-the-form).

**Keeps track until the offer.** Stages, follow-ups due and interview dates.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/img/board-dark.webp">
  <img src="site/public/img/board-light.webp" alt="Applications by stage, with follow-ups due and interview dates">
</picture>

## Install on a Mac

For a Mac with an Apple Silicon chip (M1 or newer). You need a paid Claude plan (Pro or Max); the app walks you through signing in.

1. Download the newest `job-hunt-<version>-arm64.dmg` from the [releases page](https://github.com/longtngo/job-hunt/releases/latest).
2. Open the file and drag job-hunt into Applications.
3. Open job-hunt. The first time, macOS says it cannot check the app for malware and will not open it. That is expected: the app is not signed by Apple. Click Done, open System Settings, go to Privacy & Security, scroll down to the message about job-hunt and click Open Anyway. Confirm with your password. After that it opens like any other app.

Prefer a single step? Paste this into Terminal. It downloads the same file, checks it, replaces any older copy and opens the app, with no warning screen:

```sh
curl -fsSL --proto '=https' https://github.com/longtngo/job-hunt/releases/latest/download/install.sh | sh
```

### Removing job-hunt

1. In job-hunt, open the profile menu (top right), choose Profile & settings, then choose Sign out of Claude. This removes the sign-in from your Keychain.
2. Click the job-hunt icon in the menu bar and turn off Start when I log in. In the same menu, choose Open data folder, then Quit job-hunt.
3. Move the data folder you just opened to the Trash (your jobs and settings are in it), then drag job-hunt from Applications to the Trash.

## Install on Ubuntu

For Ubuntu 22.04 or newer on a 64-bit Intel or AMD PC. You need a paid Claude plan (Pro or Max); the app walks you through signing in.

Paste this into a terminal. It downloads the package and installs it:

```sh
d=$(mktemp -d) && wget -qO "$d/job-hunt-amd64.deb" https://github.com/longtngo/job-hunt/releases/latest/download/job-hunt-amd64.deb && sudo apt install "$d/job-hunt-amd64.deb"
```

Type your password when asked (nothing shows as you type) and press Enter to confirm. apt may print two messages that are normal: `Note, selecting 'job-hunt' instead of '…/job-hunt-amd64.deb'`, and `Notice: Download is performed unsandboxed as root …` (the file sits in a private temporary folder). Then open job-hunt from your apps (press the Super key and type job-hunt).

To upgrade, quit job-hunt from its icon in the top bar, then run the same command and open job-hunt again.

### Removing job-hunt from Ubuntu

1. In job-hunt, open the profile menu (top right), choose Profile & settings, then choose Sign out of Claude.
2. Click the job-hunt icon in the top bar and turn off Start when I log in. If the menu does not show it, run `rm -f ~/.config/autostart/job-hunt.desktop`. Then choose Quit job-hunt.
3. Run `sudo apt remove job-hunt`.
4. Run `rm -rf ~/.config/job-hunt`. This deletes your jobs and settings.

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

Open the profile menu (top right), then Profile & settings, upload your resume, and set your preferences. Optionally add LinkedIn under the profile menu, then Integrations: log in to LinkedIn inside the app, and give your profile by reading it from there, uploading LinkedIn's PDF (on your profile: More, then Save to PDF), or pasting the text. Then add job links. The page My skills, under Profile & settings, lists the skills read from your resume and LinkedIn profile, which count toward each job's score. With context folders added, it also takes skills found in the reports there. Matching them costs one more AI call for each new job, and the new score is the one auto-dismiss filters by.

Upgrading: an existing home starts with LinkedIn at "No login", even if it already has your LinkedIn text. Open the profile menu (top right), then Integrations, and click Log in once.

## Fill the form

On an employer's application page, Fill the form in the browser extension puts in your application details and the job's resume, and drafts the long answers. You check them and press Submit yourself; the app keeps what you sent, on the job's Progress tab. Your details and saved answers are under Settings, Application answers. Some sites, such as those hosted by Ashby, save what is filled in as a draft before you press Submit.

Apply for me, an agent that filled and sent applications in its own browser, was removed in 2027. What it sent is still on each job's Progress tab. Its browser profile, `apply-profile` under `JOB_HUNT_HOME`, is no longer used and can be deleted.

## AI tools (MCP)

Settings, AI tools lets the Side chat, essay drafts and the resume maker draw on your own notes and reports in **context folders**: you choose the folders, and the AI can search and read the `.md`, `.markdown` and `.txt` files in them, never change them. Emails, phone numbers, ticket ids, IP addresses, tokens and passwords are hidden before the AI sees any text. Nothing has to be installed. Other MCP servers can be added there too. Each source is switched on for the chat there; the Side chat can also search the web. Essays and the resume maker use the context folders only, each with its own switch. A draft that used your files waits for your approval before it goes in the page, and a fact found in them is added to My career only when you say yes. My skills reads the context folders for skills when you press it, whatever the ticks say.

## Environment

| Variable | Meaning |
| --- | --- |
| `JOB_HUNT_HOME` | Data directory. Default `~/.job-hunt`. |
| `PORT` | API port. Default 3333. |
| `API_PORT` | Web dev server only: the API port its `/api` proxy targets. Default 3333. Set it to match `PORT`. |
| `JOB_HUNT_ALLOW_CUSTOM_MCP` | Unset is off. Set it to `1` to allow custom MCP servers in Settings, AI tools, and context folders other than `~/reports`. |
| `JOB_HUNT_AI=fake` | Canned AI output. Needs `JOB_HUNT_HOME`. Any other value is refused at start. |
| `JOB_HUNT_READER=fake` | Canned page reader. Needs `JOB_HUNT_HOME`. LinkedIn's browser still starts but cannot reach the network (it resolves no host). Any other value is refused at start. |

Scripts that call the API directly: the Host must be `127.0.0.1:<PORT>` or `localhost:<PORT>`, and every write (POST, PUT, PATCH, DELETE) needs the header `x-job-hunt: 1`, for example `curl -X POST -H 'x-job-hunt: 1' http://127.0.0.1:3333/api/...`.

## Releasing

See [docs/RELEASING.md](docs/RELEASING.md): versions, the tag, approving the publish step, and what to do when the Mac runner is unavailable.

## Tests

```sh
pnpm nx run-many -t lint test build typecheck
pnpm nx e2e web-e2e
```
