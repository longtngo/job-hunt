# Job hunt Chrome extension

Sends a job link to Job hunt. Built as an unpacked Manifest V3 extension.

## Build

```sh
pnpm nx build extension        # -> dist/apps/extension
node apps/extension/scripts/render-icons.mjs   # after editing apps/web/public/icon-small.svg
```

## Load

`chrome://extensions` -> Developer mode -> Load unpacked -> pick `dist/apps/extension`.

Then open the extension's Options and set the app address. The field starts on the default in
`apps/extension/src/origin.ts` (`DEFAULT_ADDRESS`), which points at the production deployment; for a dev server set
`http://localhost:4200`. An empty address means "not set up"; anything else must be an `https:` origin, or `http:`
on `localhost` / `127.0.0.1`.

A page that was already open keeps what it had. Across a reload its content script is orphaned and its plus signs
stay; a page opened before the install has none at all. Reload that page. An orphaned tab says so when you use a
surface it owns ("Job hunt was updated - reload this page"), and the corner button is such a surface even on a page
with no plus signs.

## Test

```sh
pnpm nx test extension         # unit specs plus the real-Chrome specs (*.chrome.spec.ts)
```

The real-Chrome specs launch Playwright's bundled Chromium with `--headless=new`. `headless: false` plus that
flag is required: Playwright's old headless mode stops an MV3 extension from loading at all.

Every spec runs against a fake API on a loopback port and seeds that address into the extension, and the harness
aborts and fails on any request to a prod host. No test ever sends to a real deployment.