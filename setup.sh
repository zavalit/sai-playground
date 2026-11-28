#!/usr/bin/env bash
# One-time setup of the SAI playground (re-run after changing UPSTREAM_REF).
# Needs: macOS, Docker Desktop, Homebrew, git, nvm. Never asks for sudo.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPSTREAM="$ROOT/upstream/sai-js"
REF="$(tr -d '[:space:]' < "$ROOT/UPSTREAM_REF")"
REPO="https://github.com/hackers4peace/sai-js.git"
# outside upstream's npm workspaces and only ever run inside Linux containers
LINUX_ONLY_DIRS=(ui/authorization examples/vuejectron services/id)

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

step "Toolchain"
command -v brew >/dev/null || die "Homebrew is required"
command -v git >/dev/null || die "git is required"
docker info >/dev/null 2>&1 || die "Docker Desktop is not running"
[[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]] || die "nvm not found"
command -v mkcert >/dev/null || brew install mkcert
# shellcheck disable=SC1091
. "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
cd "$ROOT"
nvm install >/dev/null
nvm use --silent
echo "node $(node -v), npm $(npm -v), mkcert $(mkcert -version 2>&1)"

step "Upstream sai-js @ ${REF:0:12}"
[[ -d "$UPSTREAM/.git" ]] || git clone --no-checkout "$REPO" "$UPSTREAM"
# after `clone --no-checkout` HEAD may already be REF with an empty work tree
if [[ "$(git -C "$UPSTREAM" rev-parse HEAD 2>/dev/null || true)" != "$REF" || ! -f "$UPSTREAM/package.json" ]]; then
  git -C "$UPSTREAM" cat-file -e "$REF^{commit}" 2>/dev/null || git -C "$UPSTREAM" fetch --quiet origin
  git -C "$UPSTREAM" checkout --quiet --detach "$REF"
fi
git -C "$UPSTREAM" log -1 --format='%h %cs %s'

step "Upstream dependencies (host) and build"
# the host runs the seed and Temporal helpers from these
(cd "$UPSTREAM" && npm ci --no-audit --no-fund)
(cd "$UPSTREAM" && npx turbo run build --filter='./packages/*')

step "Linux-only dependencies (inside node:26-slim)"
# vite/rolldown ship per-platform native bindings: install them for Linux
for dir in "${LINUX_ONLY_DIRS[@]}"; do
  echo "-- $dir"
  docker run --rm -v "$UPSTREAM:/sai" -w "/sai/$dir" node:26-slim npm ci --no-audit --no-fund --loglevel=error
done

step "TLS certificate"
# upstream's environments/dev/scripts/mkcert.sh without `mkcert -install`:
# the playground browsers pin this certificate, so no CA install (no sudo)
domains="$(sed -nE 's/^TLS_DOMAINS="?([^"]*)"?$/\1/p' "$UPSTREAM/.env")"
[[ -n "$domains" ]] || die "TLS_DOMAINS not found in upstream .env"
certs="$UPSTREAM/environments/dev/traefik/certs"
mkdir -p "$certs"
# shellcheck disable=SC2086
mkcert -key-file "$certs/key.pem" -cert-file "$certs/cert.pem" $domains

step "Playground dependencies"
npm install --no-audit --no-fund
npx playwright install chromium

step "Done"
echo "Start playing: npm start"
