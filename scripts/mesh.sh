#!/usr/bin/env bash
# Runs the native Journey Mesh CLI in a private run workspace. This is not a runner:
# arguments, output and the exit code are the CLI's own.
#
# It only does what must happen before the mesh YAML is resolved:
#   * allocate a unique SAI_RUN_DIR / SAI_HTTP_DIR (shared by the stack service and the HAR path),
#   * refuse an existing --output, so evidence of an earlier run can never be mistaken for this one,
#   * load tsx, which the installed CLI needs for its TypeScript dependencies.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  if [[ "${args[i]}" == --output && -e "${args[i + 1]:-}" ]]; then
    echo "Output already exists: ${args[i + 1]}; use a fresh --output directory" >&2
    exit 2
  fi
done

mkdir -p .runtime
SAI_RUN_DIR="$(mktemp -d "$ROOT/.runtime/run.XXXXXX")" || exit 2
export SAI_RUN_DIR SAI_HTTP_DIR="$SAI_RUN_DIR/http"
export NODE_OPTIONS="--import=tsx ${NODE_OPTIONS:-}"

node_modules/.bin/journey-mesh "$@" &
child=$!
trap 'kill -TERM "$child" 2>/dev/null' INT TERM
wait "$child"; code=$?
while kill -0 "$child" 2>/dev/null; do wait "$child"; code=$?; done

# The stack service disposes of $SAI_RUN_DIR/stack itself. If it is still there, disposal failed:
# keep the workspace for diagnosis instead of hiding it.
if [[ -e "$SAI_RUN_DIR/stack" ]]; then
  echo "Run workspace kept for inspection: $SAI_RUN_DIR" >&2
else
  rm -rf "$SAI_RUN_DIR"
fi
exit "$code"
