# Fribench documentation

[简体中文](README.zh-CN.md) · [Project home](../README.md) · [Self-hosted pairing v0.4.5](pairing.md)

## Fribench account mode

| Task | Start here |
| --- | --- |
| Use the mobile app | [Sign-in, conversations and files](fribench.md) · [Presentations](fribench.md#presentations) · [Video and downloads](fribench.md#video-and-downloads) · [Task alerts](fribench.md#task-alerts-and-updates) |
| Develop and troubleshoot | [Local setup](CONTRIBUTING.md#development-and-verification) · [GitHub CI](CONTRIBUTING.md#github-ci) · [Targeted checks](CONTRIBUTING.md#checks-by-affected-area) |
| Operate the service | [Accounts and migration](owner-deployment.md#fribench-account-mode) · [Engines](owner-deployment.md#multi-engine-access) · [Updates and recovery](owner-deployment.md#windows-connector-updates) · [Release acceptance](owner-deployment.md#candidate-validation-and-promotion) |
| Investigate connectivity | [Browser sign-in](owner-deployment.md#browser-session-recovery) · [Computer readiness](owner-deployment.md#recovery-and-codex-capability-checks) · [Direct transfer and admin diagnostics](owner-deployment.md#automatic-file-transfer-and-optional-task-alerts) |
| [Security](SECURITY.md) | Trust boundaries, file access, identities and incident response |

## Optional browser extension

| Guide | Scope |
| --- | --- |
| [Browser extension](../extension/README.md) | Optional experimental installation, side-panel chat, page grants, screenshots, zoom and limits |
| [Browser architecture](browser-agent.md) | MCP, trusted caller identity, encrypted routing and acceptance boundaries |
| [Composite controls](../extension/docs/composite-controls.md) | Nested controls, native pointer validation and zoomed screenshot regression |

## Self-hosted pairing and historical records

The v0.4.5 [deployment guide](deployment.md), [upgrade notes](release-0.4.5.md) and [changelog](../CHANGELOG.md) cover pairing releases. Versions, test counts and deployment status in historical reviews apply to the recorded runs.

- [2026-09-04 browser rollout (Chinese)](browser-rollout-2026-09-04.md)
- [September architecture review](refactoring-2026-09.md)
- [2026-09-09 extension review](../extension/docs/refactor-2026-09-09.md)
- [2026-10-03 code review (Chinese)](code-review-2026-10-03.zh-CN.md)
- [2026-10-03 background/history review (Chinese)](history-recovery-review-2026-10-03.zh-CN.md)
- [2026-10-16 review](code-review-2026-10-16.md) · [中文](code-review-2026-10-16.zh-CN.md)
- [v0.4.2 review](code-review-2026-10-17.md) · [中文](code-review-2026-10-17.zh-CN.md)
- [v0.4.3 review](code-review-0.4.3.md) · [中文](code-review-0.4.3.zh-CN.md)
- [v0.4.4 code review](code-review-0.4.4.md)
- [Production source review](code-review-2026-10-21.md)
