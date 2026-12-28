# Releasing the desktop app

A release publishes the Mac app (`job-hunt-<version>-arm64.dmg` plus `install.sh`), the Ubuntu package (`job-hunt-amd64.deb`) and the Chrome extension (`job-hunt-extension.zip`) on the [releases page](https://github.com/longtngo/job-hunt/releases). The workflow is `.github/workflows/desktop-release.yml`; it runs when a `v*` tag is pushed.

## Versions

Versions look like `2026.12.1`: year, month, then a counter that restarts at 0 each month. `scripts/bump-version.mjs` works out the next one from today's date and the root `package.json`. The tag must be `v` plus exactly that version, or the workflow stops before building anything.

The app checks GitHub for a newer release a minute after it starts and then once a day. When it finds one, it shows "Update available" and adds a download item to its menu.

## Before you start

- The GitHub environment `release` exists, with you as a required reviewer.
- The tag ruleset `release-tag` restricts `v*` tags, with you on its bypass list.
- `main` is clean and pushed, and the full test gate is green on it.

## Steps

1. **Bump the version** on a branch off `main`:

   ```sh
   node scripts/bump-version.mjs   # prints the new version, e.g. 2026.12.1
   git commit -am "chore(release): 2026.12.1"
   ```

   Merge it to `main` and push `main`.

2. **Check the version on the commit you are about to tag.** Tagging a commit that still has the old version fails the release:

   ```sh
   git fetch origin
   git show origin/main:package.json | grep '"version"'
   ```

3. **Tag that commit and push the tag:**

   ```sh
   git tag -a v2026.12.1 -m v2026.12.1 origin/main
   git push origin v2026.12.1
   ```

   GitHub prints "Bypassed rule violations" for the tag. That is expected: the ruleset blocks everyone else, and you bypass it.

4. **Watch the run** in the Actions tab (`desktop-release`). It builds both platforms in parallel:
   - **Mac** (`macos-latest`): builds the DMG, runs the packaged smoke test, and runs Playwright through the app and its Helper binary as plain node.
   - **Ubuntu** (`ubuntu-24.04`): builds the `.deb`, then `apps/desktop/scripts/linux-sandbox-check.sh` installs it with Ubuntu's user-namespace restriction on. It checks that the app and its Chrome for Testing start with the sandbox on. This job also uploads `job-hunt-extension.zip`, which the web build makes.

5. **Approve the publish step.** When both builds pass, `publish` waits for the `release` environment. Open the run, click Review deployments, tick `release`, then click Approve and deploy. It creates the release with the four files and notes generated from the commits.

6. **Edit the release notes.** Replace the generated notes with: what's new, the version and the run that built it, how to update from the last version, and the Mac and Ubuntu install commands from the README.

7. **Check the published release:**

   ```sh
   curl -fsSL https://github.com/longtngo/job-hunt/releases/latest/download/install.sh | grep -E "^  (url|sha256)="
   curl -fsSLI -o /dev/null -w '%{http_code}\n' https://github.com/longtngo/job-hunt/releases/latest/download/job-hunt-amd64.deb
   curl -fsSLI -o /dev/null -w '%{http_code}\n' https://github.com/longtngo/job-hunt/releases/latest/download/job-hunt-extension.zip
   ```

   Then install it on a Mac and on Ubuntu, sign in, and run one real job.

## When it goes wrong

- **The Mac build sits queued, then is cancelled** ("The job was not acquired by Runner of type hosted"): GitHub has no Mac runner free. Nothing in the code is wrong. Re-run only the failed job later: `gh run rerun <run id> --failed`. Publish runs only when both builds pass.
- **The Mac runner stays unavailable and the release can't wait:** build on a Mac by hand from the tag, with the same steps as the workflow's Mac job. That means `pnpm install --frozen-lockfile`; the builds, with `NODE_ENV=production` set (`pnpm nx run api:build:production`, `pnpm nx run web:build`, which also makes `dist/apps/web/job-hunt-extension.zip`, and `pnpm nx run desktop:build`); `pnpm nx run desktop:package -- --mac`; the smoke checks; then `node apps/desktop/scripts/make-install-sh.mjs dist/desktop/job-hunt-<version>-arm64.dmg <version> dist/desktop/install.sh`. Download the Ubuntu `.deb` from the run's `release-files-Linux` artifact, then `gh release create v<version>` (or `gh release upload` if the release exists) with all four files: the DMG, `install.sh`, the `.deb` and `dist/apps/web/job-hunt-extension.zip`. Say in the release notes that the Mac file was built by hand. v2026.12.0 was released this way.
- **"tag … does not match package.json version":** the tag is on the wrong commit. Delete it (`git push origin :refs/tags/v<version>` and `git tag -d v<version>`), then go back to step 2.
- **The Ubuntu sandbox check fails:** do not publish. A failure there means the shipped app or its browser would start without its sandbox, or not start at all, on current Ubuntu. Run the same script locally: `bash apps/desktop/scripts/linux-sandbox-check.sh dist/desktop/job-hunt-amd64.deb`. It needs sudo, installs the package, and restores the system setting it changes.
