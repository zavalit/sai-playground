# SAI Playground

Play [Solid Application Interoperability](https://solid.github.io/data-interoperability-panel/specification/) as Alice, Bob, Kim or Dan, each in their own isolated browser window. Watch what happens as they authorize apps, share, request access, invite and revoke.

It runs the unmodified [sai-js](https://github.com/hackers4peace/sai-js) stack (Vuejectron, the Authorization Agent UI and Community Solid Server), pinned in `UPSTREAM_REF`.

```sh
pnpm setup       # once: sai-js clone, installs, certificate and Chromium
pnpm start       # stack up → seed → role windows + panel
pnpm stop        # shut the interactive stack down
```

Requirements: Node 26, pnpm 10.14.0, Docker with Compose, git and mkcert. Interactive windows need a desktop; the regression also runs headlessly on Linux. On macOS, setup can install mkcert through Homebrew and select Node through nvm. No `/etc/hosts` or DNS changes are needed. Install workspace dependencies with pnpm; `npm run setup`, `npm start` and `npm run stop` remain script aliases.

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

## Bob's grant regression

The single mesh in [jobs/bob-app-grant](jobs/bob-app-grant) runs the same modeled successful journey against three SAI commits. Bob enters his seeded credentials through the UI, confirms consent, opens his own data, and must see **both Neon and Glitch**. It uses the published Journey Mesh 0.1.0 packages and the Editor's Draft vocabulary bundled with that release. It does not import SAI's `ujg/` implementation.

```sh
nvm use
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm check:bob --validate

# One revision: default is the fixed commit; returns the genuine journey exit code.
pnpm check:bob --revision ca60ecc19fb1bb89a4dc5056735c8a8e1de9b5c2

# All three revisions, sequentially, with a separate expected-transition verdict.
pnpm regression:bob
```

| Revision | Expected journey outcome | Browser grant response |
| --- | --- | --- |
| `58e3b166` (original playground) | fail after consent | authenticated GET `/bob/a7t2kq`: 403 |
| `ba8915e4` (immediate parent of fix) | same failure | 403 |
| `ca60ecc1` ([December 8 fix](https://github.com/hackers4peace/sai-js/commit/ca60ecc19fb1bb89a4dc5056735c8a8e1de9b5c2)) | pass; both projects visible | 200 |

Each mesh invocation checks out the selected full SHA, builds a private copy with upstream's npm lockfiles, generates a local development certificate, starts and seeds the stack, and drains Temporal. It transforms frontend modules and waits for Vite's dependency metadata to settle before opening a fresh browser context; this prevents cold dependency optimization from reloading a consumed OAuth callback. The source identity is recorded in `run.json`. The local vendor implements infrastructure and pure client bindings; selectors and interactions live in the YAML-LD UJG. Input is pointer navigation plus declared focus moves and text entry for the credentials.

Stop the interactive SAI stack before running a regression: upstream fixes its container names, subnet and ports, so these runs cannot coexist on one Docker engine. The managed service refuses collisions and never stops borrowed containers. Its `.runtime/sai.lock/owner.json` identifies ownership. If a process is killed without cleanup, inspect that owner and Docker before manually recovering the lock; do not remove it while the managed stack is running. The interactive checkout and `UPSTREAM_REF` are not changed by regression runs.

Results are printed at completion under `jobs/bob-app-grant/out/`. Each run contains its genuine run/test records, `report/report.json`, screenshots, bootstrap/container diagnostics and sanitized HTTP evidence. HAR capture observes the browser's real authenticated registry requests; only method, origin/path, timestamp, status and credential presence are published. Raw HARs remain private and are removed after confirmed stack cleanup. The test browser accepts the stack's development certificate, including historical service workers; interactive windows retain their certificate pin.

Comparison adds `regression.json` and two `*-vs-fixed` comparison directories. Historical run records stay failed. Overall success requires both historical failures to occur at the post-consent checkpoint, with a registration GET 200 followed by the authenticated grant GET 403, and the fixed revision to complete the journey with grant GET 200. Setup, cleanup, observer, missing-evidence and unrelated UI failures never satisfy that expectation. The plans and locked tooling must match across runs.

Use a fresh destination with `--output <directory>`. To recheck a complete comparison or downloaded CI matrix without executing journeys:

```sh
pnpm regression:bob --verify-only --output jobs/bob-app-grant/out/<comparison>
```

The workflow runs each revision on a separate Ubuntu runner and aggregates their records. Its matrix rows validate expected outcomes without rewriting journey verdicts. There is no scheduled execution or publication. The command wrapper supplies the `tsx` loader required by the published reporting dependency; no installed package is patched.

## Shared infrastructure

- **`app/main.ts`** runs `docker compose up`, which is idempotent. It seeds when the fixture is missing, then launches one persistent Chromium per role and serves the panel. Setup, seeding, TLS probes and Compose commands share the parameterized runtime in `journey-mesh/vendor-sai`; the mesh uses an independently owned stack.
- **Reaching `*.docker`:** the role browsers map `*.docker` to Traefik on `127.0.0.1:443` with `--host-resolver-rules`. They accept exactly upstream's dev certificate by its key hash (`--ignore-certificate-errors-spki-list`), so service workers work and no CA install is needed.
- **`compose.override.yaml`** is the only change to upstream's stack:
  - tracing is off, and Tempo, Grafana and Temporal UI don't start;
  - Fuseki's JVM heap is capped, because the VM's OOM killer otherwise picks it;
  - dnsmasq stops publishing host port 53.
- **Seeding** uses upstream's own tools: `packages/repl/cmd.ts seed-env`, with the Temporal-idle loop from its Playwright fixtures. A reset also restarts the Solid services, because each seed provisions new storage records.
- **Two kinds of install:** setup installs `ui/authorization`, `examples/vuejectron` and `services/id` inside a Linux container, because they run in containers and need Linux native bindings. Upstream's root dependencies are installed on the host, because the seed runs there. Upstream keeps its npm lockfiles; only this playground uses pnpm.
