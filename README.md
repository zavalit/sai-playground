# SAI Playground

Play [Solid Application Interoperability](https://solid.github.io/data-interoperability-panel/specification/) as Alice, Bob, Kim or Dan, each in their own isolated browser window. Watch what happens as they authorize apps, share, request access, invite and revoke.

It runs the unmodified [sai-js](https://github.com/hackers4peace/sai-js) stack (Vuejectron, the Authorization Agent UI and Community Solid Server), pinned in `UPSTREAM_REF`.

```sh
pnpm setup       # once: sai-js clone, installs, certificate and Chromium
pnpm start       # stack up → seed → role windows + panel
pnpm stop        # shut the interactive stack down
```

Requirements: Node 26, pnpm 10.14.0, Docker with Compose, git and mkcert. Interactive windows need a desktop; the regression also runs headlessly on Linux. On macOS, setup can install mkcert through Homebrew and select Node through nvm. No `/etc/hosts` or DNS changes are needed. Standalone setup (`pnpm setup`) installs only production dependencies (`pnpm install --frozen-lockfile --prod --filter .`) and builds `@sai-playground/sai-runtime` (`pnpm build:runtime`) without Journey Mesh; for full-workspace development and Journey Mesh execution, run `pnpm install --frozen-lockfile` and `pnpm build` (`pnpm build:mesh`). `npm run setup`, `npm start` and `npm run stop` remain script aliases.

The first start takes several minutes while the Solid servers boot. Later starts take seconds, because the stack keeps running between sessions. The stack uses about 5 GB of Docker Desktop's default 8 GB. If services ever get killed for lack of memory, raise it in Settings → Resources.

## Playing

```sh
ROLES=alice,kim npm start     # which roles get a window (default alice,bob)
LOGIN=manual npm start        # use the email/password form instead of instant sign-in
npm start -- --reset          # start from a freshly re-seeded world
CDP_PORT=9300 npm start       # let scripts drive the role windows (alice 9300, bob 9301, kim 9302, dan 9303)
```

The panel docks on the right of the screen and the role windows tile the rest.

Each role window:
- keeps its own profile;
- has a colored name badge in the bottom-left corner;
- opens Vuejectron, the Authorization UI, and a small *activity tap* tab that feeds the panel.

**The panel** (<http://localhost:7700>, opens in its own window) shows:
- a card per role, with buttons to focus its window, open its app, Authorization UI or WebID, or open a closed role;
- a live timeline, one color per role:
  - **activity**: each role's SAI activity stream;
  - **http**: requests to the auth server, registry, data pods and WebIDs, including the redirects between app and Authorization UI;
  - **error**: failures, including RPC errors hidden inside HTTP 200;
  - **system**: windows opening, startup and reset progress.

  Click a row for its payload.

**Reset world** in the panel re-seeds everything and reopens the open roles with fresh profiles. It takes about 30 seconds.

`Ctrl-C` closes the windows. The stack keeps running, so the next `npm start` is fast.

For an isolated interactive smoke check, set `SAI_UPSTREAM_DIR` to a separately prepared SAI checkout and `SAI_PROFILES_DIR` to a fresh profile directory. Use the same checkout override when stopping it. This keeps the saved playground's checkout, Garage storage and browser profiles untouched; it still needs exclusive use of SAI's Docker names and ports.

## The cast

| Role | Login (password `password`) | Seeded peers | Vuejectron |
|---|---|---|---|
| **alice** · owner | alice@acme.example | bob, kim | authorized |
| **bob** · collaborator | bob@yoyodyne.example | alice, dan | authorized |
| **kim** · recipient | kim@encom.example | alice | authorized |
| **dan** · first-timer | dan@yoyodyne.example | bob | **never** |

Bob registers Alice with no grant, Kim has no data from Alice yet, and Dan and Kim don't know each other. Each of these is where a scenario starts.

## Scenarios

1. [First-time authorization](scenarios/01-first-time-authorization.md): Dan
2. [Share a project](scenarios/02-share-a-project.md): Alice → Kim, live update without a reload
3. [Access request](scenarios/03-access-request.md): Alice asks, Bob approves
4. [Invitation](scenarios/04-invitation.md): Dan invites Kim
5. [Revocation](scenarios/05-revocation.md): Alice revokes Kim, then the app (exploratory; builds on 2)
6. [Browse authorizations](scenarios/06-browse-authorizations.md): read-only

## Journey Mesh integration

The playground separates the independent SAI infrastructure runtime (`packages/sai-runtime`) from its optional Journey Mesh integration (`journey-mesh/vendor-sai`) and playground-specific scenarios (`jobs/bob-app-grant/`). The dependency direction flows inward toward `@sai-playground/sai-runtime`:

```text
Standalone Playground (app/, scripts/setup-upstream.mjs) ──▶ @sai-playground/sai-runtime ◀── @sai-playground/vendor-sai ◀── Journey Mesh
```

Normal Mesh execution runs directly through the native `journey-mesh` CLI (`pnpm mesh`), with `scripts/mesh.sh` allocating a private per-run workspace, refusing existing `--output` directories, and supplying `NODE_OPTIONS=--import=tsx` for the installed 0.1.0 CLI.

| Component | Scope | Responsibility |
|---|---|---|
| `@sai-playground/sai-runtime` (`packages/sai-runtime`) | Independent | Shared SAI Docker Compose, readiness, seeding, TLS, and subprocess runtime (no Journey Mesh dependency) |
| `@sai-playground/vendor-sai/web/plugin` | Reusable | Resolves touchpoint URLs, user credentials, entry routes, and transition values |
| `@sai-playground/vendor-sai/stack/service` | Reusable | Optional managed SAI dev stack (Compose, readiness, opt-in seeding, warming, HAR projection) built on `@sai-playground/sai-runtime` |
| `jobs/bob-app-grant/` (`*.mesh.yaml`, `*.ujg.yamlld`, `regression.yaml`) | Playground | Bob's grant UJG model, seeded credentials, and regression expectations |
| `scripts/verify-regression.mjs` | Playground | Verifies `regression.yaml` expectations against native run records and `accept-comparison` |
| `app/`, `actors.json`, `setup.sh` | Playground | Standalone interactive multi-window playground |

### Example A: Existing SAI installation (external mode)

Run a modeled journey against an already running SAI installation (for example, `pnpm start` or a remote deployment) without provisioning Docker, cloning `sai-js`, or seeding data:

```yaml
kind: suite
label: Sign in to an existing SAI application
model:
  use: '@journey-mesh/model-ujg/plugin'
tests:
  my-app:
    journeys:
      - id: alice
        source: ./my-app.ujg.yamlld
        select: urn:example:scenario:sign-in
        executor: web
executors:
  web:
    use: '@journey-mesh/executor-playwright/plugin'
    options:
      browser: chromium
      headless: ${HEADLESS:-true}
    client:
      use: '@sai-playground/vendor-sai/web/plugin'
      options:
        touchpoints:
          urn:example:touchpoint:web: { baseURL: '${SAI_APP_URL}' }
        users:
          urn:example:persona:alice: { username: '${SAI_USER_EMAIL}', password: '${SAI_USER_PASSWORD}' }
        entries: { example.app: / }
        transitionValues:
          urn:example:transition:email: { source: user.username }
          urn:example:transition:password: { source: user.password }
```

- **Dependencies:** Node 26, pnpm, Playwright Chromium, `@sai-playground/vendor-sai` (no Docker or `mkcert` required).
- **Environment variables:** `SAI_APP_URL`, `SAI_USER_EMAIL`, `SAI_USER_PASSWORD` (external integrations must supply their own credentials).
- **Commands:** `pnpm mesh validate my-app.mesh.yaml` and `pnpm mesh test my-app.mesh.yaml --output out/run`.
- **Resource ownership & fixtures:** Non-owning. Nothing is provisioned, seeded, reset, or stopped.
- **Evidence & limitations:** Native run record (`run.json`), `report/report.json`, and observer screenshots are written to `--output`. Vendor-SAI does not collect HAR files in external mode (configure Playwright `recordHar` directly if needed).

### Example B: Managed SAI installation

Provision an isolated SAI development stack for a pinned `sai-js` commit, optionally replacing the tested frontend application and opting into fixture seeding:

```yaml
services:
  source:
    use: '@journey-mesh/service-git/plugin'
    options:
      repository: https://github.com/hackers4peace/sai-js.git
      sha: ${SAI_REVISION}
      directory: ../../.runtime/source-cache
  stack:
    use: '@sai-playground/vendor-sai/stack/service'
    inputs:
      source: { service: source, output: source }
    options:
      root: ../..
      directory: ${SAI_RUN_DIR}/stack
      httpDirectory: ${SAI_HTTP_DIR}   # optional: omit if not recording HAR
      fixtures: seed                   # none (default) | seed
      # applications: [{ origin: 'https://my-app.docker', directory: 'examples/my-app' }]
```

- **Dependencies:** Node 26, pnpm, Docker with Compose, `mkcert` (plus `libnss3-tools` on Linux), Playwright Chromium.
- **Environment variables:** `SAI_REVISION` (40-character commit SHA); `SAI_RUN_DIR` and `SAI_HTTP_DIR` (allocated per run by `scripts/mesh.sh`).
- **Commands:** `SAI_REVISION=<sha> pnpm mesh validate <mesh.yaml>` and `SAI_REVISION=<sha> pnpm mesh test <mesh.yaml> --output <fresh-dir>`.
- **Resource ownership:** `service-git` owns the content-addressed checkout cache (`.runtime/source-cache`). `vendor-sai` owns `<SAI_RUN_DIR>/stack` and `<SAI_RUN_DIR>/http`, protects host ports/container names with `.runtime/sai.lock`, and disposes owned containers, volumes, and workspaces on exit or cancellation.
- **Fixtures:** `fixtures: none` (default) leaves data untouched; `fixtures: seed` runs `seed-env`, restarts Solid services, and drains Temporal.

### Example C: Historical regression (`bob-app-grant`)

[jobs/bob-app-grant](jobs/bob-app-grant) runs the same UJG journey against `before-fix` (`ba8915e4...`) and `fixed` (`ca60ecc1...`) defined in [regression.yaml](jobs/bob-app-grant/regression.yaml).

```sh
nvm use
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck && pnpm test
pnpm validate:bob

# Run one revision (writes genuine journey verdict and exit code)
SAI_REVISION=ba8915e4d0e97f6464e576d78546ea369dc77d88 pnpm mesh test jobs/bob-app-grant/bob-app-grant.mesh.yaml --output jobs/bob-app-grant/out/before-fix
SAI_REVISION=ca60ecc19fb1bb89a4dc5056735c8a8e1de9b5c2 pnpm mesh test jobs/bob-app-grant/bob-app-grant.mesh.yaml --output jobs/bob-app-grant/out/fixed

# Compare natively and verify regression expectations
pnpm mesh compare jobs/bob-app-grant/out/before-fix jobs/bob-app-grant/out/fixed --output jobs/bob-app-grant/out/comparison
node scripts/verify-regression.mjs verify jobs/bob-app-grant/regression.yaml jobs/bob-app-grant/out
```

| Revision | Expected journey outcome | Browser grant response |
| --- | --- | --- |
| `ba8915e4` (`before-fix`) | fail at `urn:sai:state:returned` | authenticated GET `/bob/a7t2kq`: 403 |
| `ca60ecc1` (`fixed`) | pass all operations; Neon and Glitch visible | authenticated GET `/bob/a7t2kq`: 200 |

- **Evidence & security:** Each run writes `run.json`, `report/report.json`, automatic state screenshots, accessibility reports (`@journey-mesh/report-axe`), and sanitized HTTP evidence (`sai-playground/http/v1`: timestamp, method, origin/path, status, authorization-header boolean). Raw HAR files are never published and are deleted after cleanup. Review screenshots and axe reports for sensitive data before external publication.
- **Known limitations:**
  - `@journey-mesh/observer-axe` captures screenshots on successfully asserted states only (not failed state assertions).
  - `@journey-mesh/report-renderer` is not distributed in the installed `0.1.0` packages; inspect `report/report.json` or `regression.md` directly, or serve the output directory from a Journey Mesh workspace checkout with `pnpm --filter @journey-mesh/report-renderer serve <run-directory>`.
  - Stop the interactive `pnpm start` stack before running managed regressions (both use SAI's fixed host ports and container names; `.runtime/sai.lock` prevents concurrent managed runs).

## Shared infrastructure

- **`app/main.ts`** runs `docker compose up`, which is idempotent. It seeds when the fixture is missing, then launches one persistent Chromium per role and serves the panel. Setup, seeding, TLS probes and Compose commands share the parameterized runtime in `packages/sai-runtime`; the mesh uses an independently owned stack, and both coordinate exclusive access to SAI's fixed host ports and container names via `.runtime/sai.lock`.
- **Reaching `*.docker`:** the role browsers map `*.docker` to Traefik on `127.0.0.1:443` with `--host-resolver-rules`. They accept exactly upstream's dev certificate by its key hash (`--ignore-certificate-errors-spki-list`), so service workers work and no CA install is needed.
- **`compose.override.yaml`** is the only change to upstream's stack:
  - tracing is off, and Tempo, Grafana and Temporal UI don't start;
  - Fuseki's JVM heap is capped, because the VM's OOM killer otherwise picks it;
  - dnsmasq stops publishing host port 53.
- **Seeding** uses upstream's own tools: `packages/repl/cmd.ts seed-env`, with the Temporal-idle loop from its Playwright fixtures. A reset also restarts the Solid services, because each seed provisions new storage records.
- **Two kinds of install:** setup installs `ui/authorization`, `examples/vuejectron` and `services/id` inside a Linux container, because they run in containers and need Linux native bindings. Upstream's root dependencies are installed on the host, because the seed runs there. Upstream keeps its npm lockfiles; only this playground uses pnpm.
