# SAI Journey Mesh integration — Simplification and reusable stack refactoring

## 1. Context

Repository: https://github.com/zavalit/sai-playground

Pull request: https://github.com/zavalit/sai-playground/pull/1

Reference implementation: https://github.com/openuji/journey-checks

Execution framework: https://github.com/openuji/journey-mesh

The playground currently integrates Journey Mesh to execute a modeled SAI authorization journey against historical and fixed revisions of `sai-js`.

The integration works, but contains unnecessary custom execution orchestration, hardcoded environment assumptions and scenario-specific infrastructure.

Refactor the integration so that other SAI applications, existing SAI installations and eventually SAI itself can reuse it with minimal effort.

## 2. Objectives

- Use existing Journey Mesh functionality wherever possible.
- Remove redundant custom execution scripts.
- Separate reusable SAI infrastructure from application-specific configuration.
- Support both externally running and automatically managed SAI stacks.
- Make the mesh configuration the primary integration entry point.
- Preserve genuine journey outcomes, regression verification and execution evidence.
- Reduce the amount of code and configuration a new SAI application must provide.
- Preserve the existing interactive playground functionality.

The target developer experience is:

```bash
pnpm exec journey-mesh test journeys/application.mesh.yaml
```

## 3. Scope and constraints

### In scope

- `sai-playground` repository.
- Existing local `vendor-sai` package.
- SAI stack lifecycle and deployment configuration.
- Journey Mesh configuration.
- Custom scripts and CI workflow.
- Existing reporting and evidence capabilities.
- Documentation and automated tests.

### Explicitly out of scope

- Changes to `openuji/journey-mesh`.
- Changes to `hackers4peace/sai-js`.
- Journey Mesh version upgrades.
- New upstream plugin contracts or CLI commands.
- New UJG specification features.
- Implementing another journey execution framework.
- Implementing a custom visual report renderer.
- Publishing new npm packages.

Use the currently installed Journey Mesh version and its actual supported APIs.

Inspect installed package implementations before selecting configuration options. Do not invent configuration properties or rely on functionality available only on the latest upstream branch.

## 4. Architectural principles

Maintain a clear separation between the following layers.

| Layer                   | Responsibility                                                                |
| ----------------------- | ----------------------------------------------------------------------------- |
| UJG model               | Intended user experience, states, transitions, commands and declared bindings |
| Mesh configuration      | Execution, environment, users, touchpoints and observers                      |
| SAI integration         | SAI-specific infrastructure lifecycle                                         |
| Journey Mesh            | Generic journey execution, evidence and reporting                             |
| CI workflow             | Revision matrix, execution and artifact publication                           |
| Regression verification | Expected differences between historical and fixed executions                  |

Do not move execution details, infrastructure configuration or screenshot instructions into the semantic UJG graph.

Do not introduce a custom abstraction when an existing Journey Mesh capability already solves the problem.

Hardcoded values are acceptable when they express genuine product or protocol semantics. They are not acceptable when they unnecessarily restrict reusable infrastructure to the current playground, actor or example application.

## 5. Remove the custom Journey Mesh execution wrapper

Review:

```text
scripts/bob-app-grant.mjs
```

Replace its generic execution responsibilities with the native Journey Mesh CLI.

Remove duplicated functionality for:

- CLI argument parsing.
- Spawning the Journey Mesh CLI.
- Signal forwarding where already handled by Journey Mesh.
- Journey validation.
- Test execution.
- Native report generation.
- Native comparison generation.
- Scenario-specific output path construction.

The normal execution path must use:

```bash
pnpm exec journey-mesh validate <mesh>
pnpm exec journey-mesh test <mesh> --output <directory>
```

Comparison generation must use the existing native comparison command or reporter API:

```bash
pnpm exec journey-mesh compare \
  <baseline-directory> \
  <candidate-directory> \
  --output <comparison-directory>
```

Use package scripts only as short, transparent aliases if they improve usability.

Remove `scripts/bob-app-grant.mjs` once all essential behavior has been migrated.

Before deleting the wrapper, account for:

- Unique runtime directory allocation.
- Output isolation.
- Source revision selection.
- Credential configuration.
- Configuration fingerprints.
- Runtime directory cleanup.
- Preservation of the genuine execution exit code.

Do not silently remove these guarantees.

Where behavior is still necessary and not provided by Journey Mesh, assign it to the appropriate local service lifecycle, CI configuration or minimal generic helper.

## 6. Refactor the SAI vendor package

Review:

```text
journey-mesh/vendor-sai/
├── package.json
└── src/
    ├── runtime.ts
    ├── stack.ts
    ├── web.ts
    └── evidence.ts
```

Retain this package as the reusable integration boundary.

It must not depend on the Bob authorization scenario.

It must not require Vuejectron as the application being tested.

It must not require the playground's actor definitions or repository layout.

Organize the package around responsibilities rather than individual scenarios.

A possible structure is:

```text
vendor-sai/
├── src/
│   ├── runtime.ts
│   ├── configuration.ts
│   ├── services/
│   │   ├── stack.ts
│   │   └── fixtures.ts
│   ├── web/
│   │   └── client.ts
│   └── evidence/
│       └── http.ts
├── package.json
└── README.md
```

This structure is illustrative. Avoid unnecessary file splitting, excessive abstractions or renaming existing public exports without a practical reason.

Maintain compatibility with existing interactive playground consumers of the shared runtime.

## 7. Support two deployment modes

### 7.1 External SAI stack

Allow a journey to execute against an already running SAI installation.

This should be the simplest integration mode for third-party developers.

An external installation must not require:

- Cloning the SAI repository.
- Installing SAI dependencies.
- Building SAI packages.
- Generating TLS certificates.
- Starting Docker containers.
- Seeding or resetting the installation.
- Stopping or deleting existing resources.

Only configure the application URL, actor bindings, browser options and required observers.

Reuse the existing Journey Mesh external Compose service where Docker service inspection is explicitly required.

Do not require Docker integration for ordinary browser execution against an externally hosted SAI installation.

External mode must be non-owning. Cleanup must never destroy externally managed resources.

### 7.2 Managed SAI stack

Support provisioning an isolated SAI development installation for CI and regression testing.

Reuse the existing Journey Mesh Git source service.

The managed service remains responsible for:

- Preparing the source checkout.
- Building dependencies.
- Preparing development TLS configuration.
- Starting the owned deployment.
- Checking readiness.
- Preparing explicitly requested fixtures.
- Collecting diagnostics.
- Disposing owned resources.

Preserve resource ownership guarantees and cancellation handling.

The managed service must never interfere with an interactive or externally running SAI installation.

## 8. Remove playground-specific infrastructure assumptions

Audit all hardcoded values in `runtime.ts`, `stack.ts`, `web.ts`, `evidence.ts` and related setup scripts.

Classify each value as:

1. Stable SAI implementation detail.
2. Configurable SAI deployment default.
3. Application-specific configuration.
4. Scenario-specific configuration.
5. Generic execution behavior already handled by Journey Mesh.

In particular, review:

| Current assumption               | Required direction                                    |
| -------------------------------- | ----------------------------------------------------- |
| `vuejectron.docker`              | Application touchpoint or optional development preset |
| `auth.docker`, `reg.docker`      | Deployment defaults, configurable where applicable    |
| Fixed Docker Compose paths       | Deployment configuration                              |
| Fixed service names              | Deployment configuration or Compose-derived values    |
| Fixed host ports                 | Deployment configuration or Compose-derived values    |
| `.runtime/sai.lock`              | Explicit resource ownership and isolation             |
| Bob-specific runtime directories | Generic per-run workspace                             |
| `actors.json`                    | Playground fixture source, not a vendor dependency    |
| `reg-alice/sparql`               | Fixture-specific configuration                        |
| Vuejectron asset warming         | Optional application preparation                      |
| Authorization UI asset warming   | SAI development-stack preparation                     |
| npm build commands               | Reusable SAI development tooling                      |
| Browser TLS bypass flags         | Explicit development-only configuration               |
| Historical resource IDs          | Regression-specific expectations                      |

Keep sensible defaults for the existing SAI development stack.

Do not require users to specify every internal SAI implementation detail in every mesh file.

Prefer a reusable development preset with optional overrides over a large collection of mandatory parameters.

Derive values from existing Compose or SAI configuration where reliable. Do not duplicate information already available from the deployment.

Do not add speculative support for deployment platforms that are not currently needed.

## 9. Preserve existing infrastructure fixes

The refactoring must not reintroduce previously resolved CI failures.

Preserve:

- Correct host UID/GID handling for bind-mounted files.
- Ownership recovery for files generated by containers.
- Loopback-only binding of development HTTP and HTTPS ports where required.
- Port conflict detection before deployment.
- Resource ownership validation.
- Cleanup following partial initialization failures.
- Cleanup following cancellation or failed journeys.
- Docker engine identity checks before deleting resources.
- Protection against deleting unrelated directories.
- Prevention of stale evidence reuse.
- SAI readiness and Temporal settlement checks.
- Development frontend warming where required to avoid OAuth callback reloads.

These behaviors may be reorganized, but must not be removed without an equivalent verified replacement.

## 10. Simplify the web client

Review:

```text
journey-mesh/vendor-sai/src/web.ts
```

This client already relies on generic Journey Mesh client-binding infrastructure.

Keep it as a thin local integration until an appropriate generic client is available in the installed Journey Mesh version.

It should be responsible only for:

- Resolving application entry URLs.
- Resolving configured touchpoints.
- Resolving configured user credentials.
- Resolving transition values through existing Journey Mesh bindings.

It must not contain:

- Bob-specific behavior.
- Vuejectron-specific navigation.
- Browser ownership.
- Journey execution orchestration.
- Application-specific assertions.
- Hidden interaction sequences.

Reuse existing Journey Mesh binding helpers.

Do not add a new local generic browser execution layer.

## 11. Make fixtures explicit

Separate SAI infrastructure readiness from scenario fixture preparation.

Starting a SAI installation and preparing Bob's project data are different responsibilities.

The managed stack must support running without the playground fixture.

For the existing regression scenario, explicitly request the existing SAI development seed behavior.

Preserve the current deterministic reset and settlement behavior for tests that require it.

For external stacks, fixture mutation must be opt-in.

Do not reset or overwrite data belonging to an existing installation by default.

Keep user credentials and test fixture values outside executable scenario logic.

## 12. Simplify HTTP evidence collection

Review:

```text
journey-mesh/vendor-sai/src/evidence.ts
```

Retain the existing sanitized HAR projection where necessary.

Make it generic across SAI journeys.

The evidence collection implementation must not know:

- Bob's identity.
- The registration resource identifier.
- The application grant resource identifier.
- The expected HTTP status.
- The historical or fixed revision.

Those are regression-specific facts.

Retain only explicitly permitted evidence fields, such as:

- Request timestamp.
- HTTP method.
- Sanitized URL.
- Response status.
- Whether an authorization header was present.

Never publish:

- Authorization tokens.
- Cookie values.
- Request or response payloads.
- Passwords.
- Raw HAR files containing sensitive information.

Make HAR filtering configurable rather than tying it permanently to `/bob/**`.

Ensure evidence is collected before owned runtime directories are released.

Document limitations when HTTP evidence cannot be collected in external mode.

Do not implement a new generic Journey Mesh HTTP observer in this phase.

## 13. Reduce regression-specific executable code

Review:

```text
scripts/regression.mjs
```

The currently installed Journey Mesh comparison capability does not replace all existing regression verification semantics.

Do not simply delete the verifier or treat a failed baseline as sufficient proof of the expected bug.

Retain the smallest necessary local verifier until equivalent native functionality exists.

Move scenario-specific facts into declarative configuration.

Suggested configuration file:

```text
jobs/bob-app-grant/regression.yaml
```

Illustrative structure:

```yaml
subjects:
  before-fix:
    revision: ba8915e4d0e97f6464e576d78546ea369dc77d88
    expectedOutcome: failed
    expectedFailedState: urn:sai:state:returned

  fixed:
    revision: ca60ecc19fb1bb89a4dc5056735c8a8e1de9b5c2
    expectedOutcome: passed

expectations:
  reachedState: urn:sai:state:consent
  successfulFinalState: urn:sai:state:projects

  http:
    registration:
      method: GET
      url: https://reg.docker/bob/p9xnub
      authenticated: true
      status: 200

    grant:
      method: GET
      url: https://reg.docker/bob/a7t2kq
      authenticated: true
      beforeFixStatus: 403
      fixedStatus: 200
```

This is a local regression configuration, not a Journey Mesh configuration extension.

The exact schema may be simplified to match existing verification requirements.

Do not build a general-purpose assertion language or regression framework.

The remaining verifier should:

- Read native Journey Mesh run records.
- Read native evidence references.
- Verify declared expected outcomes.
- Verify source identity.
- Verify the expected failure location.
- Verify the authenticated HTTP evidence and its ordering.
- Verify the successful final state.
- Reject infrastructure and observer errors.
- Verify resource release.
- Verify comparable plans and configuration.
- Reject missing, stale or inconsistent evidence.
- Return a truthful verification exit code.

Remove hardcoded scenario values from the verifier itself.

Keep the revision list in one authoritative configuration source. CI must consume or derive the same values rather than maintain another independent list.

Prefer one small, reusable verifier over several scenario-specific scripts.

## 14. Preserve the native journey graph

Keep the existing UJG model and semantic identifiers.

Do not rewrite the graph as Playwright test code.

Do not introduce duplicate state definitions solely for evidence collection.

Use the existing model documents as the source of truth for:

- States.
- Transitions.
- Commands.
- Entry points.
- Personas.
- Touchpoints.
- Observability.
- Operability.

Remove unused mesh operation aliases only when they are not referenced by observers, reporting, verification or other configuration.

The native run record must continue to contain the journey-map document, execution plan and corresponding evidence.

## 15. Use existing screenshot and reporting capabilities

Reuse the automatic state screenshot configuration already introduced in the current PR:

```yaml
observers:
  - use: "@journey-mesh/observer-axe/plugin"
    options:
      reportId: bob-app-grant.axe
      strict: false
      sourceScreenshots:
        states: true
        fullPage: true
```

Reuse the existing report interpreter:

```yaml
report:
  interpreters:
    - use: "@journey-mesh/report-axe"
```

Do not explicitly configure a separate screenshot probe for every state.

Remove obsolete commented-out screenshot probe configurations.

Retain the UX observer only when specific UX measurements or expectations are required.

Preserve native report models and evidence files.

Expected screenshot coverage:

- Historical revision: all successfully asserted states before failure.
- Fixed revision: all seven successfully asserted states.

The installed observer does not capture failed state assertions. Document this limitation rather than implementing a custom workaround.

Use test-only credentials and fixture data. Review screenshot and accessibility evidence for sensitive information before publishing externally.

## 16. Use native reporting

Use the existing Journey Mesh report and comparison formats.

Do not implement custom HTML rendering.

If a compatible native report-renderer checkout or distribution is available without upgrading Journey Mesh, use its existing commands for:

- Interactive local viewing.
- Markdown summaries.
- Static site generation.

Do not make normal journey execution depend on a full Journey Mesh source checkout.

If the renderer is not conveniently available for the installed release, preserve native report artifacts and document the viewing procedure.

Do not introduce another renderer just to solve distribution limitations.

## 17. Simplify GitHub Actions

Refactor:

```text
.github/workflows/check.yml
```

The workflow should be easy to understand without reading a custom JavaScript runner.

Target workflow:

1. Install dependencies.
2. Build the local SAI integration package.
3. Run type checks and unit tests.
4. Validate the mesh.
5. Execute the native Journey Mesh CLI for the configured revision.
6. Upload the complete run record and evidence, including on failure.
7. Generate the native comparison.
8. Verify the expected regression outcome.

Retain independent matrix executions.

Do not enable matrix fail-fast.

The comparison must run after both subjects, including when the historical journey fails.

Expected GitHub check results:

| Check                   | Expected conclusion |
| ----------------------- | ------------------- |
| Before fix              | Failed              |
| Fixed                   | Passed              |
| Regression verification | Passed              |

The historical check must remain red because its actual journey fails.

Do not use `continue-on-error` or unconditional successful exit handling to hide the genuine journey verdict.

The native comparison currently considers a failing baseline an unsuccessful comparison verdict. Preserve its generated report and original verdict, while allowing the separate expected-regression verifier to determine whether the demonstrated transition is correct.

Do not use a blanket `|| true` that also suppresses unexpected comparison generation failures.

Keep evidence upload steps configured to run after failures.

Retain diagnostic checks for leaked owned resources until the service lifecycle is demonstrably sufficient.

## 18. Target repository structure

A possible simplified structure is:

```text
sai-playground/
├── app/
├── jobs/
│   └── bob-app-grant/
│       ├── bob-app-grant.mesh.yaml
│       ├── bob-app-grant.ujg.yamlld
│       ├── regression.yaml
│       └── model/
├── journey-mesh/
│   └── vendor-sai/
├── scripts/
│   └── verify-regression.mjs
├── .github/
│   └── workflows/
│       └── check.yml
├── compose.override.yaml
├── actors.json
├── package.json
└── README.md
```

This is a target, not a requirement to remove unrelated playground setup commands.

Retain `setup.sh` or small setup entry points if they are still needed by the interactive playground.

The important requirement is that normal Journey Mesh execution does not rely on a custom scenario-specific runner.

## 19. Documentation

Document three integration examples.

### Example A: Existing SAI installation

Show the minimum configuration required to execute a modeled journey against a running application.

No managed stack, Docker provisioning or custom execution script.

### Example B: Managed SAI installation

Show how to configure a source revision, isolated stack, fixtures and application touchpoint.

### Example C: Historical regression

Show how the same journey runs against two revisions and how native evidence and comparison reports are verified.

For each example, document:

- Required dependencies.
- Required environment variables.
- Validation and execution commands.
- Evidence location.
- Resource ownership.
- Fixture mutation behavior.
- Known limitations.

Explain which components are reusable by an external application and which belong exclusively to the playground.

## 20. Testing and acceptance criteria

### Functional regression

- Historical revision fails at the expected post-consent state.
- Historical authenticated grant returns HTTP 403.
- Fixed revision successfully completes all 13 operations.
- Fixed authenticated grant returns HTTP 200.
- Both Neon and Glitch are visible in the fixed revision.
- Regression verification succeeds.
- Native comparison artifacts are generated.

### Evidence

- Native run records are generated for both subjects.
- Original UJG graph and execution plan remain available.
- All successfully asserted states have automatic screenshot evidence.
- Accessibility reports are available.
- HTTP evidence remains sanitized.
- Evidence survives failed journeys.
- Stale evidence cannot be mistaken for a new run.

### Infrastructure

- No leaked owned containers, networks or volumes.
- No undeletable owned checkout files.
- No abandoned runtime locks after successful disposal.
- Cleanup works after partial initialization failures.
- Existing external stacks are not modified or destroyed.
- Runtime directory isolation remains intact.

### Reusability

- A normal journey can be executed directly with the native Journey Mesh CLI.
- The reusable SAI integration contains no Bob-specific execution logic.
- Another application can configure a different touchpoint without modifying vendor source code.
- An existing installation can be used without provisioning a new SAI stack.
- Scenario-specific regression expectations live in configuration.
- The interactive playground still works.

### Quality

- Build succeeds.
- Type checking succeeds.
- Existing unit tests pass.
- Missing or obsolete tests are restored or corrected.
- New tests cover configurable deployment behavior, external ownership, cleanup and evidence verification.
- Existing CI fixes remain effective.
- No changes or upgrades to Journey Mesh are required.

## 21. Implementation order

Implement incrementally.

1. Inspect the current PR, installed package APIs, tests and known-good CI evidence.
2. Identify duplicated orchestration and classify hardcoded values.
3. Introduce direct native CLI execution while preserving lifecycle guarantees.
4. Parameterize the SAI runtime and separate fixture preparation.
5. Add and verify external-stack usage.
6. Extract regression expectations into configuration.
7. Reduce the remaining verifier to essential evidence checks.
8. Simplify CI, dependencies and reporting.
9. Remove obsolete scripts and configuration only after equivalent behavior is verified.
10. Run tests and the complete historical/fixed regression.
11. Update documentation and deliver a final change summary.

Avoid combining a large structural rewrite with unverified functional changes.

## 22. Required delivery

Provide:

- Summary of the implemented architecture.
- List of removed scripts and redundant code.
- List of remaining scripts and justification for each.
- List of hardcoded values removed, retained or converted into configuration.
- Minimal external-stack integration example.
- Managed-stack integration example.
- Test results.
- CI execution links.
- Evidence and comparison artifact links.
- Known limitations.
- Follow-up opportunities requiring future Journey Mesh changes.

If a capability cannot be implemented using the currently installed Journey Mesh APIs, retain the smallest necessary local implementation and document the reason.

Do not modify Journey Mesh to complete this task.

## Definition of done

The playground becomes a reference consumer of reusable SAI integration components rather than a custom journey execution system.

Other SAI applications can adopt the integration primarily through UJG models, mesh configuration and environment values.

Existing behavior, truthful execution verdicts, evidence quality and resource safety are preserved while unnecessary custom orchestration is removed.
