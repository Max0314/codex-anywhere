# Codex Anywhere · Fribench

[English](README.md) | 简体中文 · [文档索引](docs/README.zh-CN.md) · [配对版 v0.4.5](docs/pairing.zh-CN.md)

本仓库维护 [Fribench 账户版](docs/owner-deployment.md#fribench-account-mode)。通过手机访问已授权设备上的 Codex、OpenCode 和 Claude Code。参见[多引擎配置](docs/owner-deployment.md#multi-engine-access)和[开发约定](docs/CONTRIBUTING.zh-CN.md)。

## 使用

在 [Fribench](https://codex.fribench.cn/) 登录，从[下载页](https://codex.fribench.cn/download)选择目标电脑的平台。安装 Connector 后，在电脑上登录并核对设备指纹。手机端使用同一账户，选择电脑、工具和会话。可用能力取决于该设备上的应用版本、登录状态和授权。

会话、项目文件和模型服务凭据保留在执行节点。浏览器和电脑均需授权。有关设备撤销、会话隔离与漏洞报告，见[安全策略](docs/SECURITY.zh-CN.md)。

[手机使用指南](docs/fribench.zh-CN.md)介绍登录与重连、历史记录、图片与文件、视频和演示文稿、任务提醒及更新。

## 开发与发布

使用 Node.js 22.12+ 和 npm。先按[开发指南](docs/CONTRIBUTING.zh-CN.md#开发与验证)安装根目录与传输模块的两套依赖。完整检查运行 `npm run check`，构建运行 `npm run build`。

Web、Bridge 和各平台 Connector 可有不同发布版本。发布时核对[兼容性和安装验证](docs/owner-deployment.md#candidate-validation-and-promotion)。配对版版本号仅供历史参考。

[MIT 许可证](LICENSE)
