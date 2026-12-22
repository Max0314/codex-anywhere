# 文档索引 · v0.4.5

[English](README.md) | 简体中文

从 [Fribench 账户版](owner-deployment.md#fribench-account-mode)、[多引擎配置](owner-deployment.md#multi-engine-access)和[开发约定](CONTRIBUTING.zh-CN.md)开始。v0.4.5 的[发布与升级说明](release-0.4.5.zh-CN.md)适用于自托管配对版。

### Fribench 账户版

在新建会话或已有会话中，可点草稿图片的缩略图或文件名预览、缩放和切换图片。引用的图片按需读取。

视频可以调节倍速和切换沉浸模式。播放器自动选择按需读取或网页内分段播放，一种方式失败会尝试另一种。支持 MediaSource 或 ManagedMediaSource 时，可在网页内按索引分段播放普通 MP4，也可直接读取分片 MP4。小米浏览器优先尝试网页内分段播放。只有最后的整文件预览缓冲限制为 96 MiB，分段播放和主动下载不受这个限制。播放仍依赖浏览器支持原始音视频编码。连续读取最多预取三块，快速下载触发限流时新连接器会等待后继续。

部分手机浏览器在建立实时连接时不会携带登录 Cookie。网页会用同源 HTTPS 请求确认已登录的账号和浏览器设备，仅对当前连接生效。仍需验证登录状态和设备签名。若登录失效，请在普通浏览窗口重新登录。

新版 Windows 连接器和 Web 同时支持时，文件、图片及影音数据会自动尝试局域网、IPv6 或 IPv4 直连。Cloudflare STUN 及重试时的 Google STUN 可见公网地址信息。聊天和审批仍走原加密通道。前台页面空闲时可提前建立连接，浏览器开启节省流量时跳过预热。下载和播放会优先复用直连，短时未连通就用加密中转，同时继续尝试直连。切网后按需重连，只补发尚未确认的数据。新版下载自动调整并发，视频按已缓冲时长预读。旧版仍可使用。仅管理员可在设备管理中按需查看网络诊断。在线标签页按电脑保留最近 24 小时内最多 12 条事件，服务器不保存，也不收集地址、文件名或会话内容。服务端设置 `BRIDGE_DIRECT=off` 可关闭直连，`BRIDGE_BULK=off` 可关闭全部新传输能力，重连生效。

任务提醒默认关闭。iPhone 从主屏幕打开应用，点击会话标题旁的铃铛，可选择仅本次正在运行的 Codex 任务，或所有支持的电脑。单次提醒结束后自动取消，最长保留 24 小时。默认只显示电脑名和结束状态，标题可选。通知链接限本账号访问。系统设置、长时间离线和发送频率都会影响送达。邮件需绑定已验证的邮箱并启用经过审核的独立模板。详见[构建与部署说明](owner-deployment.md#automatic-file-transfer-and-optional-task-alerts)。

| 指南 | 内容 |
| --- | --- |
| [部署](deployment.zh-CN.md) | Relay、Windows/Desktop 与 Linux/headless Connector、配对、设备管理及排错 |
| [安全](SECURITY.zh-CN.md) | 信任边界、文件访问、设备身份与事件处理 |
| [参与贡献](CONTRIBUTING.zh-CN.md) | 仓库结构、检查和发布约定 |
| [浏览器插件](../extension/README.zh-CN.md) | 可选实验插件的安装、侧栏聊天、页面授权、截图、缩放和限制 |
| [浏览器架构](browser-agent.zh-CN.md) | MCP、可信调用者身份、加密路由与验收边界 |
| [复合控件](../extension/docs/composite-controls.zh-CN.md) | 内嵌控件、原生鼠标校验与缩放截图回归 |
| [v0.4.4 代码审视](code-review-0.4.4.zh-CN.md) | 已复现的问题、重构范围、验证和保留边界 |
| [线上源码审查（英文）](code-review-2026-10-21.md) | 服务器未提交改动整理、并发、删除与图片预览 |
| [更新日志](../CHANGELOG.zh-CN.md) | 已发布版本历史 |

以下为历史记录，日期、版本、测试数量和部署说明均对应当时的执行情况：

- [2026-09-04 浏览器部署验收](browser-rollout-2026-09-04.md)
- [9 月架构审视（英文）](refactoring-2026-09.md)
- [2026-09-09 插件审视](../extension/docs/refactor-2026-09-09.zh-CN.md)

- [2026-10-03 代码审视](code-review-2026-10-03.zh-CN.md)
- [2026-10-03 后台恢复与图片检查](history-recovery-review-2026-10-03.zh-CN.md)

- [2026-10-16 review](code-review-2026-10-16.md) · [中文](code-review-2026-10-16.zh-CN.md)

- [v0.4.2 review](code-review-2026-10-17.md) · [中文](code-review-2026-10-17.zh-CN.md)

- [v0.4.3 review](code-review-0.4.3.md) · [中文](code-review-0.4.3.zh-CN.md)
