# Contributing

English | [简体中文](CONTRIBUTING.zh-CN.md)

Develop for [Fribench account mode](owner-deployment.md#fribench-account-mode) and its [engine policy](owner-deployment.md#multi-engine-access). The pairing package uses v0.4.5. Verify deployed Web, Bridge and per-platform Connector versions independently.

The user sets feature priorities. When adapting to Codex, OpenCode or Claude Code updates, check the interfaces, models and permissions available on the target machine. Gate features on capabilities and report unavailable features or keep a safe existing path. Select upstream changes only for a concrete benefit to this deployment.

## Development and verification

Use Node.js 22.12+, npm, strict TypeScript and SCSS. Run both commands from the repository root on first setup and after switching to a branch with changed lockfiles.

```sh
npm ci
npm ci --prefix scripts/optional-transport --ignore-scripts
```

The root and `scripts/optional-transport` have separate lockfiles. Test type checking compiles the WebRTC worker even when direct transfer is disabled at runtime. If TypeScript cannot resolve `werift`, check the second installation step. Keep generated `build/` and `dist/` out of Git.

### GitHub CI

[CI](../.github/workflows/ci.yml) runs on pull requests and pushes to `main` or `codex/browser-agent`. Node.js 22 and 24 both run `npm run check` (types, tests, documentation and version consistency) and `npm run test:extension`. Node.js 24 also builds the Docker image. To investigate a failure email, open the run for that commit and check the first failing step.

Choose local [checks by affected area](#checks-by-affected-area) and reuse valid results. After merging, verify CI on the exact commit. Deployment and package publication require separate authorization.

## Repository map

| Path | Responsibility |
| --- | --- |
| `web/src` | React mobile UI, SCSS, localization, browser identity, history, previews, and rendering |
| `src/server` | HTTP/WebSocket relay, endpoint authentication, routing, and device registry |
| `src/connector` | Codex app-server/Desktop integration, history, files, approvals, and reconnect |
| `src/shared` | Strict protocol, authentication, encryption, activity, message, and shared file-type primitives |
| `src/browser-control` | Session/document grants, request lifetime, and MCP interface for the experimental add-on; disabled by default, opt-in |
| `extension` | Independently built MV3 extension; experimental add-on for optional existing-Session browser control |
| `test` | Integration, behavior, security, and regression tests |
| `scripts` | Relay administration plus Windows and Linux connector installation/watchdogs |
| `docs` / `deploy` | User documentation, diagrams, and optional ingress example |

Keep the top-level UI and app-server adapter as orchestration layers. Browser request lifetime and replay
belong in `bridge-request-manager`; environment/session-scoped model and permission state belong in
`session-configuration`. Connector workspace policy, approval mapping, and history projection stay in
their focused `src/connector` modules instead of accumulating in the process/RPC adapter.

## Design rules

1. Isolate accounts, devices, engines and sessions. Keep conversations and provider credentials on execution nodes. Do not add telemetry, hosted conversation storage, a general remote shell, automatic forks or automatic device trust.
2. Never expose credentials, device identity material, raw tool output, or unnecessary local paths in
   logs or the Web UI.
3. Keep explicit confirmation for local file downloads and privileged Codex actions. Inline previews
   must stay bounded, type-allowlisted, and read-only. Text and linked raster previews accept readable absolute paths without workspace-root restrictions; managed generated-image and upload readers retain their own directory checks. Desktop-owned approvals must not
   be presented as Web-actionable.
4. Add focused regression tests for behavior changes to protocol, authentication, reconnect, history, approvals, attachments, file access, rendering, optimistic messages and live animations.
5. Keep long-session work bounded and incremental. Avoid full-history reads, unstable React keys, and
   animation state derived from changing transport snapshots. Open the latest page first, enable older-page
   loading only after explicit upward browsing, preserve the scroll anchor, and surface retryable failures.
6. Treat an execution environment as an isolation boundary. Requests, secure channels, session selection,
   unread state, remembered paths, downloads, and attachment recovery must never silently move to another
   connector route. Switching environments may leave accepted work running on the previous node.
7. Update English and Simplified Chinese docs together when behavior, setup, trust boundaries, or commands
   change.
8. Treat Codex Desktop status as best-effort enrichment. Session listing and startup must not wait for it;
   coalesce concurrent refreshes, bound native calls, and keep app-server state as the fallback.
9. Stop only the connector-owned turn whose thread identity matches the current session. Do not substitute
   process termination, task archival, or a Desktop-owned action for the official app-server interrupt.
10. Bind native Desktop task calls to the destination itself. Never pick another business task as a caller
    or controller: Desktop records it as the source of a delegation and may cause replies to cross projects.
    Test both source and destination, including concurrent delivery and failure paths; a mocked success
    response alone does not prove task isolation.

Keep encryption, device authorization, protocol version and mandatory capability checks. Allow only documented compatibility and migration paths. Reject plaintext, unsupported versions and peers missing required capabilities. Mandatory wire or capability changes require coordinated Web, Bridge and Connector updates, a protocol bump and tests rejecting outdated peers. Test routing at both ends of new actions. Deploy independently only with verified bidirectional compatibility against deployed versions. Otherwise deploy the same revision together.

Keep pull requests small enough to review and explain the user-facing result. Add a dependency only when
it removes meaningful maintenance burden, is actively maintained, and does not weaken the browser,
relay, or local-computer trust boundary. Load large renderers on demand, bound their input, sanitize any
generated markup, and preserve a safe plain-text fallback.

## Checks by affected area

Prefer checks of user actions and observable results. Cases that vary only by input can share a test if failures identify the input. Advance a mock clock for timeout logic and wait for a ready connection in real reconnect tests. Preserve regression coverage for supported older clients, authorization boundaries and previous incidents.

- For history, cover summary RPCs, complete and truncated rows, generated-image references, pagination deduplication and cache invalidation without transferring Base64 tool payloads.
- For [browser extension](browser-agent.md) changes run `npm run test:extension`. Cover cancellation, document replacement and concurrent session isolation. Model-supplied task IDs or a tab ID alone cannot authorize access. Require end-to-end verification of trusted task binding and encrypted endpoint pairing before enabling remote access.
- Use the capability-gated interaction rules in `styles/_interaction.scss`. Preserve keyboard focus and selection. Ignore touch and drag for menu hover. Exercise long titles, filenames, progress and three-line activity status for layout changes. Cover long lines, highlighting fallback, Download/Close and binary or unsupported files for previews. Reserve `npm run docs:hero` for updating the [pairing guide](pairing.md) illustration.
- Run `sh -n` for each changed POSIX service script. For multi-environment changes test two simultaneous connector routes and both `desktop` and `headless` delivery.

## Security and test data

Use GitHub private vulnerability reporting for security issues. Public issues, screenshots, fixtures, and
examples must not contain credentials, real private hosts, personal project names, conversation content,
or real local paths. Use reserved example domains and documentation IP ranges.

## Resource and release checks

Use `src/connector/bounded-file.ts` for bounded previews and file snapshots; keep path authorization at the caller. Use `request-replay.ts` for mutation replay state: pending work must never be evicted with completed results. Regression tests must cover cache churn/reconnect, concurrent opens, shutdown, short reads and mutation during the final chunk.

Before release, sync affected docs, helper commands and deployment guides. Keep dated validation evidence intact. Run `npm run check` (including documentation and version checks) and `npm run build`. Match pairing package, lockfile, extension manifest and MCP versions. Build released extensions from the same commit and compare fingerprints across hosts. Annotated tags must point to tested commits. Verify signing, installation and rollback for each Fribench platform per the [deployment guide](owner-deployment.md).

Record the current and previous image IDs. After validation, check containers and concurrent builds before removing exact obsolete project image references. Keep the two latest deployments and their dependencies. Never run global prune or delete shared caches or volumes.
