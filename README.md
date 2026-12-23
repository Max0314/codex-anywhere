# Codex Anywhere · Fribench

English | [简体中文](README.zh-CN.md) · [Documentation index](docs/README.md) · [Pairing v0.4.5](docs/pairing.md)

This repository maintains the [Fribench account deployment](docs/owner-deployment.md#fribench-account-mode). Access Codex, OpenCode and Claude Code on authorized computers from your phone. See [multi-engine access](docs/owner-deployment.md#multi-engine-access) and [development guidelines](docs/CONTRIBUTING.md).

## Access

Sign in to [Fribench](https://codex.fribench.cn/) and choose your computer's platform on the [download page](https://codex.fribench.cn/download). Install the Connector, sign in on the computer and verify its fingerprint. On your phone, use the same account to select the computer, tool and conversation. Available features depend on the installed app, sign-in state and permissions.

Conversations, project files and provider credentials stay on the execution node. Both browsers and computers require authorization. See the [security policy](docs/SECURITY.md) for device revocation, session isolation and vulnerability reporting.

On mobile, you can retry a timed-out sign-in check without losing the selected computer. Scrolling back skips overlapping pages. Each timed-out thumbnail gets one automatic retry. You can retry a single image without interrupting other previews. With the updated web app and Windows Connector 0.5.0-fribench.25 or later, an established direct link can carry larger session lists and history responses. Interrupted transfers resume over the encrypted relay.

After a slow authorization renewal, the browser reconnects for fresh verification. Interrupted pagination keeps the last successful page. Missing or unreadable images can be retried manually without repeated fetches on scroll. With the updated Web app and Windows Connector .27 or later, different tabs can play or download independently.

The Bridge staggers automatic downloads across reconnects and administrator refreshes. Manual updates and pause commands remain immediate. The Web app checks for new releases on reconnect and while visible. Refresh waits for drafts, pending actions, playback and transfers.

## Development and releases

Use Node.js 22.12+ and npm. Run `npm ci` for initial setup and [choose tests by affected area](docs/CONTRIBUTING.md#checks-by-affected-area). Use `npm run check` for the full repository checks and `npm run build` for builds.

Web, Bridge and platform Connectors can have different releases. Check [compatibility and installer validation](docs/owner-deployment.md#candidate-validation-and-promotion) for each release. The pairing version is historical.

[MIT license](LICENSE)
