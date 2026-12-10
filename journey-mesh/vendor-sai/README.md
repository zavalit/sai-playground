# `@sai-playground/vendor-sai`

Reusable Journey Mesh integration for Solid Application Interoperability (SAI) applications.

## Exports

- `@sai-playground/vendor-sai/web/plugin`: thin Journey Mesh web client plugin resolving touchpoints, user credentials, entry URLs, and transition values.
- `@sai-playground/vendor-sai/stack/service`: optional managed SAI development stack service (Git source checkout via `@journey-mesh/service-git`, Docker Compose startup, readiness, opt-in seeding, frontend warming, sanitized HAR collection, and owned resource disposal).
- `@sai-playground/vendor-sai/runtime`: shared SAI Docker Compose, readiness, seeding, and TLS helper runtime used by both the managed service and the interactive playground.

## Deployment modes

### 1. External SAI installation (no stack service)

Omit `services` and `target` in the mesh YAML and configure only `@sai-playground/vendor-sai/web/plugin` with your application URL and user credentials.

- **Ownership:** non-owning; nothing is provisioned, seeded, reset, or stopped.
- **Docker:** not required for browser execution. If container log inspection is explicitly desired, use `@journey-mesh/service-docker/external`.
- **HTTP evidence:** vendor-sai does not collect HAR files in external mode; configure Playwright `recordHar` directly if needed.

### 2. Managed SAI development stack

Pair `@journey-mesh/service-git/plugin` (pointing to a shared checkout cache) with `@sai-playground/vendor-sai/stack/service`:

- `root`: repository root containing `.runtime` and optional `compose.override.yaml`.
- `directory`: per-run owned stack workspace (must be a child of `<root>/.runtime` and never contain the Git checkout cache).
- `httpDirectory` *(optional)*: per-run directory where Playwright writes `traffic.<id>.har` for sanitized `sai-playground/http/v1` projection before cleanup.
- `fixtures`: `none` (default, leaves data untouched) or `seed` (runs `seed-env`, restarts Solid services, and drains Temporal).
- `applications` *(optional)*: list of `{ origin, directory }` frontends to probe and warm alongside `ui/authorization` (defaults to Vuejectron).
