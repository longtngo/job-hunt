# Job hunt Chrome extension

Sends a job link to Job hunt, and fills in an application form you have open. Built as an unpacked Manifest V3 extension.

## Plus signs

A plus sign after a job link sends that job to Job hunt. On LinkedIn, Dice, Built In, Greenhouse, Lever, Ashby,
SmartRecruiters and Jobvite, a grey check instead of the plus means the job is already there, in any state: to decide,
applied, passed or closed. The extension looks this up by itself, for the links that get a plus, when a page opens, when
links are added to it, and when you come back to its tab.

- With the app off or out of reach you see plus signs only. Sending a job twice adds no second copy.
- Paired with the desktop app there are no grey checks: its pairing code may add jobs, not look them up.
- Everywhere else, company pages included, you see plus signs only. A page could find out which jobs it names are in your
  Job hunt by timing how fast the checks are drawn, so no other site gets them. The job sites above still could.
- On a page that never stops adding links, the lookups slow down after 1,000 links.

## Fill the form

Press **Fill the form** on an application page, click the toolbar icon, use the same item in the right-click menu, or
press Alt+Shift+F. It
fills your details, attaches your resume, fills answers you saved and has the AI write the rest. What the AI wrote is
marked until you check or change it. A list shows what is left for you, and Reset takes the answers out again, except
a Yes/No button pair or a radio button that had no choice before: those stay.
An answer you changed stays too, until you press **Clear that too**; **Put back** then returns your words.

The **Fill the form** button beside the round Job hunt button can be hidden on all sites from that button's menu or
the toolbar icon's right-click menu; the same two places, and Options, show it again.

- It never sends the form. You press Submit.
- It never gives voluntary questions (gender, race, disability, veteran status and the like) to the AI, unless you
  turn on "Fill these questions for me" in Job hunt's Settings, Application answers. Then a question worded in a way
  the rules do not know goes to the AI on its own: the question, its options, your saved answer to it and the job's
  title and company, nothing else.
- It never guesses pay, agrees to anything or signs for you.
- It asks before the first fill on each site (on Greenhouse, Ashby and Lever: each company), in Chrome's own popup
  under the toolbar icon, never inside the page. Anything but a press on **Fill the form** there is a no. In full
  screen it asks in a small window. Options shows how many sites have your yes, and **Forget them** clears it.

It works with the web app only for now, not with the desktop app. It recognizes these questions by their wording, in
English, so check the form before you send it.

Known limits:

- One yes on a shared host (docs.google.com) covers every form there.
- A page that sends itself some time after a field changes will do so with our answers in it.
- If a password manager writes its own text over ours, Reset removes that text too.
- Where the form sits inside a company's own page, a dishonest page around it can trick a click into marking an
  answer checked. It cannot send the form or read the answers.

## Build

```sh
pnpm nx build extension        # -> dist/apps/extension
pnpm nx build web              # builds the extension too, and ships dist/apps/web/job-hunt-extension.zip
node apps/extension/scripts/render-icons.mjs   # after editing apps/web/public/icon-small.svg
```

`nx build web` needs the `zip` binary. `scripts/stamp.mjs` runs at the end of the extension build: it stamps the
manifest `version` from the root `package.json` and `version_name` from a content hash of every other file, so the
`0.0.1` in `public/manifest.json` is always overwritten. The web app compares that hash to tell whether the installed
extension matches the one it ships.

## Load

Users install it from Settings > Extension in the app: download the zip, unzip it, then `chrome://extensions` ->
Developer mode -> Load unpacked.

For development, load the build directly: `chrome://extensions` -> Developer mode -> Load unpacked -> pick
`dist/apps/extension`.

The extension's Options open by themselves on install; enter the app's address and press Test there.
The field starts empty on a new install; for a dev server set `http://localhost:4200`. An empty address means
"not set up"; anything else must be an `https:` origin, or `http:` on `localhost` / `127.0.0.1`.

A page that was already open keeps what it had. Across a reload its content script is orphaned and its plus signs
stay; a page opened before the install has none at all. Reload that page. An orphaned tab says so when you use a
surface it owns ("Job hunt was updated - reload this page"), and the corner button is such a surface even on a page
with no plus signs.

## Test

```sh
pnpm nx test extension         # unit specs plus the real-Chrome specs (*.chrome.spec.ts), side by side; the timing specs last, alone
```

The real-Chrome specs launch Playwright's bundled Chromium with `--headless=new`. `headless: false` plus that
flag is required: Playwright's old headless mode stops an MV3 extension from loading at all.

Most specs run against a fake API on a loopback port and seed that address into the extension. `fill-forms` starts the
built API with its fake AI instead, so run `pnpm nx build api` first. The harness aborts and fails on any request to a
prod host. No test ever sends to a real deployment.