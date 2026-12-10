#!/usr/bin/env bash
# One-time interactive setup. The managed mesh calls the same runtime.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPSTREAM="$ROOT/upstream/sai-js"
REF="$(tr -d '[:space:]' < "$ROOT/UPSTREAM_REF")"
REPO="https://github.com/hackers4peace/sai-js.git"
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null || die "git is required"
command -v docker >/dev/null || die "Docker is required"
docker info >/dev/null 2>&1 || die "Docker is not running"
if [[ "$(node -p 'Number(process.versions.node.split(".")[0]) >= 26' 2>/dev/null || true)" != true ]]; then
  [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]] || die "Node 26 or nvm is required"
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  cd "$ROOT"
  nvm install
  nvm use --silent
fi
if ! command -v mkcert >/dev/null; then
  if [[ "$(uname -s)" == Darwin ]] && command -v brew >/dev/null; then brew install mkcert
  else die "Install mkcert before running setup"; fi
fi
command -v pnpm >/dev/null || die "pnpm 10.14.0 is required"
cd "$ROOT"
pnpm install --frozen-lockfile --prod --filter .
pnpm build:runtime

[[ -d "$UPSTREAM/.git" ]] || git clone --no-checkout "$REPO" "$UPSTREAM"
if [[ "$(git -C "$UPSTREAM" rev-parse HEAD 2>/dev/null || true)" != "$REF" || ! -f "$UPSTREAM/package.json" ]]; then
  git -C "$UPSTREAM" cat-file -e "$REF^{commit}" 2>/dev/null || git -C "$UPSTREAM" fetch --quiet origin
  git -C "$UPSTREAM" checkout --quiet --detach "$REF"
fi
node scripts/setup-upstream.mjs "$UPSTREAM"
pnpm exec playwright install chromium
echo "Start playing: pnpm start"
