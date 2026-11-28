# SAI Playground

Play [Solid Application Interoperability](https://solid.github.io/data-interoperability-panel/specification/) as Alice, Bob, Kim or Dan, each in their own isolated browser window. Watch what happens as they authorize apps, share, request access, invite and revoke.

It runs the unmodified [sai-js](https://github.com/hackers4peace/sai-js) stack (Vuejectron, the Authorization Agent UI and Community Solid Server), pinned in `UPSTREAM_REF`.

```sh
npm run setup    # once: mkcert, Node 26 (nvm), sai-js clone, installs, certificate
npm start        # stack up → seed → role windows + panel
npm run stop     # shut the stack down
```

Requirements: macOS, Docker Desktop, Homebrew, git and nvm. No sudo, no `/etc/hosts`, no DNS changes.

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

## How it works

- **`app/main.ts`** runs `docker compose up`, which is idempotent. It seeds when the fixture is missing, then launches one persistent Chromium per role and serves the panel.
- **Reaching `*.docker`:** the role browsers map `*.docker` to Traefik on `127.0.0.1:443` with `--host-resolver-rules`. They accept exactly upstream's dev certificate by its key hash (`--ignore-certificate-errors-spki-list`), so service workers work and no CA install is needed.
- **`compose.override.yaml`** is the only change to upstream's stack:
  - tracing is off, and Tempo, Grafana and Temporal UI don't start;
  - Fuseki's JVM heap is capped, because the VM's OOM killer otherwise picks it;
  - dnsmasq stops publishing host port 53.
- **Seeding** uses upstream's own tools: `packages/repl/cmd.ts seed-env`, with the Temporal-idle loop from its Playwright fixtures. A reset also restarts the Solid services, because each seed provisions new storage records.
- **Two kinds of install:** `npm run setup` installs `ui/authorization`, `examples/vuejectron` and `services/id` inside a Linux container, because they only run in containers and need Linux native bindings. Upstream's root dependencies are installed on macOS, because the seed runs on the host.
