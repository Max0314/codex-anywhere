# Codex Anywhere · Fribench

[English](README.md) | 简体中文 · [文档索引](docs/README.zh-CN.md) · [配对版 v0.4.5](docs/pairing.zh-CN.md)

本仓库维护 [Fribench 账户版](docs/owner-deployment.md#fribench-account-mode)。通过手机访问已授权设备上的 Codex、OpenCode 和 Claude Code。参见[多引擎配置](docs/owner-deployment.md#multi-engine-access)和[开发约定](docs/CONTRIBUTING.zh-CN.md)。

## 使用

在 [Fribench](https://codex.fribench.cn/) 登录，从[下载页](https://codex.fribench.cn/download)选择目标电脑的平台。安装 Connector 后，在电脑上登录并核对设备指纹。手机端使用同一账户，选择电脑、工具和会话。可用能力取决于该设备上的应用版本、登录状态和授权。

会话、项目文件和模型服务凭据保留在执行节点。浏览器和电脑均需授权。有关设备撤销、会话隔离与漏洞报告，见[安全策略](docs/SECURITY.zh-CN.md)。

回到手机网页时，登录复核超时可手动重试。电脑状态待确认时会保留原来的选择。上翻会自动跳过重复的历史页，图片超时会自动重试一次。手动重新加载单张图片时，其他预览会继续加载。使用 Windows 连接器 0.5.0-fribench.25 或更高版本及新版网页时，已有直连可以传输较大的会话列表和历史记录。直连中断时会自动通过加密中转补发。

网络慢导致登录复核超时，网页会重新验证。上翻中断后会保留已读取的内容，点击重试可从中断页继续。图片文件不存在或不可读时，短时间内滚动和切屏不会反复读取，仍可手动重试。新版网页搭配 Windows 连接器 .27 起，同一浏览器的不同标签页可以分别播放或下载。连续请求失败时可手动重试。

发布 Windows 稳定版时，服务器会错开自动下载通知，并控制后台安装包的传输速度，为登录和会话留出带宽。此设置只针对更新，不影响图片、视频和普通文件。重连和管理员刷新也会排队，手动更新和暂停立即生效。安装仍会等待电脑空闲。网页会在重新连接及前台使用时检查新版，等草稿、传输、播放和待处理操作结束后刷新。离线设备下次连接时再检查。

## 开发与发布

使用 Node.js 22.12+ 和 npm。首次安装运行 `npm ci`，按[改动范围](docs/CONTRIBUTING.zh-CN.md#按改动范围验证)验证。完整检查运行 `npm run check`，构建运行 `npm run build`。

Web、Bridge 和各平台 Connector 可有不同发布版本。发布时核对[兼容性和安装验证](docs/owner-deployment.md#candidate-validation-and-promotion)。配对版版本号仅供历史参考。

[MIT 许可证](LICENSE)
