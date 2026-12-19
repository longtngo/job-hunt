# Job hunt Chrome extension

Sends a job link to Job hunt. Built as an unpacked Manifest V3 extension.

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

The extension's Options open by themselves on install; press Test there. Set the app address if it is not the default.
The field starts on the default in `apps/extension/src/origin.ts` (`DEFAULT_ADDRESS`), which points at the production
deployment; for a dev server set `http://localhost:4200`. An empty address means "not set up"; anything else must be an
`https:` origin, or `http:` on `localhost` / `127.0.0.1`.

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