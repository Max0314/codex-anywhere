# Codex Anywhere · Fribench

English | [简体中文](README.zh-CN.md) · [Documentation index](docs/README.md) · [Pairing v0.4.5](docs/pairing.md)

This repository maintains the [Fribench account deployment](docs/owner-deployment.md#fribench-account-mode). Access Codex, OpenCode and Claude Code on authorized computers from your phone. See [multi-engine access](docs/owner-deployment.md#multi-engine-access) and [development guidelines](docs/CONTRIBUTING.md).

## Access

Sign in to [Fribench](https://codex.fribench.cn/) and choose your computer's platform on the [download page](https://codex.fribench.cn/download). Install the Connector, sign in on the computer and verify its fingerprint. On your phone, use the same account to select the computer, tool and conversation. Available features depend on the installed app, sign-in state and permissions.

Conversations, project files and provider credentials stay on the execution node. Both browsers and computers require authorization. See the [security policy](docs/SECURITY.md) for device revocation, session isolation and vulnerability reporting.

See the [mobile guide](docs/fribench.md) for sign-in and recovery, history, images and files, video, presentations, task alerts and updates.

## Development and releases

Use Node.js 22.12+ and npm. Follow [development setup](docs/CONTRIBUTING.md#development-and-verification) to install both the root and transport dependencies. Run `npm run check` for repository checks and `npm run build` to build the app.

Web, Bridge and platform Connectors can have different releases. Check [compatibility and installer validation](docs/owner-deployment.md#candidate-validation-and-promotion) for each release. The pairing version is historical.

[MIT license](LICENSE)
