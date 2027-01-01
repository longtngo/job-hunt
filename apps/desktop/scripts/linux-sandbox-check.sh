#!/usr/bin/env bash
# Installs the .deb on Ubuntu 24.04 with unprivileged user namespaces restricted, and proves the app and its browser stay sandboxed.
# usage: linux-sandbox-check.sh <path to .deb>     (needs passwordless sudo)
#        linux-sandbox-check.sh --scan-pid <pid>   (only the argv scan, on any running process tree)
set -euo pipefail

fail() { echo "FAIL: $*" >&2; exit 1; }

# One argument per line. Chromium rewrites its children's argv into one space-joined string, so split on NUL and on spaces
# (ponytail: /opt/job-hunt paths and the check's own flags hold no spaces; a spaced user-data-dir only splits into harmless words).
# shellcheck disable=SC2020 # tr maps NUL and space to newline
args_of() { tr '\0 ' '\n\n' <"/proc/$1/cmdline" 2>/dev/null || true; }
is_renderer() { args_of "$1" | grep -qx -- '--type=renderer'; }

# Positive match on the sandbox-off flags, one argument per line (NUL-split, so no quoting trap in a name).
BAD='^--(no-sandbox|disable-gpu-sandbox|disable-seccomp-filter-sandbox|disable-namespace-sandbox|disable-setuid-sandbox)(=|$)'

# pid and all its descendants, one per line.
tree_of() {
  local p
  echo "$1"
  for p in $(pgrep -P "$1" || true); do tree_of "$p"; done
}

# Fails when the tree has no renderer (the scan would prove nothing) or any process carries a sandbox-off flag.
scan_tree() {
  local pids p hit renderer=0
  kill -0 "$1" 2>/dev/null || fail "argv scan: pid $1 is not running"
  pids=$(tree_of "$1")
  for p in $pids; do
    if is_renderer "$p"; then renderer=1; fi
    hit=$(args_of "$p" | grep -E -- "$BAD" || true)
    [ -z "$hit" ] || fail "argv scan: pid $p runs with $hit"
  done
  [ "$renderer" = 1 ] || fail "argv scan: no renderer process under pid $1"
}

if [ "${1:-}" = --scan-pid ]; then
  [ -n "${2:-}" ] || fail "usage: $0 --scan-pid <pid>"
  scan_tree "$2"
  echo "scan clean"
  exit 0
fi

deb=${1:-}
[ -f "$deb" ] || fail "usage: $0 <path to .deb>"
deb=$(realpath "$deb")

unset ELECTRON_DISABLE_SANDBOX

ud=$(mktemp -d /tmp/jhs.XXXXXX)
pid=
prior=
cleanup() {
  if [ -n "$pid" ]; then
    local pids alive
    pids=$(tree_of "$pid" | tac)
    for p in $pids; do kill "$p" 2>/dev/null || true; done
    # wait (at most 10 s) for them to stop writing into $ud
    for _ in $(seq 20); do
      alive=0
      for p in $pids; do ! kill -0 "$p" 2>/dev/null || alive=1; done
      [ "$alive" = 1 ] || break
      sleep 0.5
    done
  fi
  [ -z "$prior" ] || sudo sysctl -w "kernel.apparmor_restrict_unprivileged_userns=$prior" >/dev/null || true # put the machine setting back
  rm -rf "$ud" || true
}
trap cleanup EXIT
# Every launch keeps to the scratch folder: its own temp folder (the API empties it at start) and its own XDG config (autostart).
mkdir "$ud/tmp" "$ud/xdg"
export TMPDIR="$ud/tmp" XDG_CONFIG_HOME="$ud/xdg"

prior=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 >/dev/null
[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = 1 ] || fail "the userns restriction did not stick"

sudo apt-get update -qq
if [ -z "${DISPLAY:-}" ] && ! command -v xvfb-run >/dev/null; then sudo apt-get install -y xvfb; fi
sudo apt-get install -y --reinstall --allow-downgrades "$deb"

res=/opt/job-hunt/resources
test -x "$res/claude/claude" || fail "missing $res/claude/claude"
test -f "$res/api/main.js" || fail "missing $res/api/main.js"
test -f "$res/web/index.html" || fail "missing $res/web/index.html"
test -f "$res/api/node_modules/better-sqlite3/prebuilds/linux-x64.node" || fail "missing the better-sqlite3 prebuild"
"$res/api/node_modules/@vscode/ripgrep-linux-x64/bin/rg" --version || fail "the packaged ripgrep does not run"
app=/opt/job-hunt/job-hunt
cli="$res/api/node_modules/playwright/cli.js"

# The browser profile only covers .../job-hunt/browsers/..., as in the real app's data folder.
data="$ud/job-hunt"

# no display on a CI runner: give the app a virtual one
run_app() { if [ -z "${DISPLAY:-}" ]; then xvfb-run -a "$app" "$@"; else "$app" "$@"; fi; }

run_app --smoke --user-data-dir="$data/smoke" || fail "smoke test exited $?"

run_app --user-data-dir="$data/scan" &
pid=$!
for i in $(seq 60); do
  for p in $(tree_of "$pid"); do
    ! is_renderer "$p" || break 2
  done
  sleep 0.5
  [ "$i" != 60 ] || fail "timed out waiting for a renderer"
done
scan_tree "$pid"
# proves the redirect reached the app (the file is written just after the window opens)
for i in $(seq 20); do
  [ ! -f "$ud/xdg/autostart/job-hunt.desktop" ] || break
  sleep 0.5
  [ "$i" != 20 ] || fail "the app did not write its autostart file under the scratch XDG_CONFIG_HOME"
done

ELECTRON_RUN_AS_NODE=1 "$app" "$cli" --version || fail "playwright cli did not run as plain node"

# the same flags the app's own installer uses (browser-install.service.ts)
PLAYWRIGHT_BROWSERS_PATH="$data/browsers" ELECTRON_RUN_AS_NODE=1 "$app" "$cli" install --no-shell chromium || fail "browser install failed"
chrome=$(find "$data/browsers" -path '*/chromium-*/chrome-linux64/chrome' -type f | head -n 1)
[ -n "$chrome" ] || fail "no chrome under $data/browsers"
"$chrome" --headless=new --dump-dom about:blank >/dev/null || fail "headless chrome exited $?"

echo LINUX-SANDBOX-OK
