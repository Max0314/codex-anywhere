const windowsDownload = document.getElementById("download");
const pendingKey = "fribench.codex.download.pending";
let startingDownload = false;
async function startWindowsDownload(afterLogin = false) {
    if (startingDownload) return;
    startingDownload = true;
    windowsDownload.disabled = true;
    const status = document.getElementById("status");
    status.textContent = "正在准备下载…";
    try {
      const response = await fetch("/api/releases/stable", {
        cache: "no-store",
      });
      if (response.status === 401) {
        if (afterLogin) {
          status.textContent = "此浏览器还未建立登录状态，请重新登录后下载。";
        } else {
          try { sessionStorage.setItem(pendingKey, "windows"); } catch {}
          location.assign("/_fribench/auth/login?return_to=" + encodeURIComponent("/download?start=windows"));
        }
        return;
      }
      if (response.status === 403) {
        const { error } = await response.json().catch(() => ({}));
        status.textContent = error === "device_revoked"
          ? "此浏览器的授权已撤销。请重新登录 Fribench。"
          : "当前 Fribench 账号没有下载权限。";
        return;
      }
      if (!response.ok) throw Error();
      const release = await response.json();
      if (!/^\/downloads\/(?:[a-z0-9][\w.-]*\/){1,2}[a-z0-9][\w.-]*\.exe$/i.test(release.path)) throw Error();
      status.textContent = "正在启动下载。可在浏览器的下载列表中查看进度。";
      location.assign(release.path);
    } catch {
      status.textContent = "暂时无法下载，请稍后重试。";
    } finally {
      startingDownload = false;
      windowsDownload.disabled = false;
    }
}
windowsDownload.addEventListener("click", () => void startWindowsDownload());
const returnUrl = new URL(location.href);
if (returnUrl.searchParams.get("start") === "windows") {
  returnUrl.searchParams.delete("start");
  history.replaceState(history.state, "", returnUrl);
  let pending = false;
  try {
    pending = sessionStorage.getItem(pendingKey) === "windows";
    sessionStorage.removeItem(pendingKey);
  } catch {}
  if (pending) void startWindowsDownload(true);
}
fetch("/api/releases/windows-info", { cache: "no-store" }).then(async response => {
  if (!response.ok) return;
  const info = await response.json();
  if (typeof info.version !== "string" || !Number.isSafeInteger(info.bytes) || info.bytes <= 0) return;
  document.getElementById("windows-version").textContent =
    `${info.version} · ${(info.bytes / 1048576).toFixed(1)} MiB`;
  document.getElementById("windows-signature").textContent = info.windowsPublisherSigned
    ? "安装包含 Windows 发布者签名。"
    : "此安装包未使用 Windows 发布者证书，下载或打开时可能出现信誉提示。";
}).catch(() => {});

const platforms = document.getElementById('platform');
const results = document.getElementById('platform-results');
const mac = /Mac/i.test(navigator.platform);
const linux = /Linux/i.test(navigator.platform);
const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent) || (mac && navigator.maxTouchPoints > 1);
let manuallySelected = false;
let releases = [];
let needsLogin = false;
let failed = false;
function renderPlatform() {
  const target = platforms.value;
  const windows = target === 'win32-x64';
  document.getElementById('windows-stable').hidden = !windows;
  document.getElementById('windows-help').hidden = !windows;
  results.replaceChildren();
  if (!target) return;
  const rows = releases.filter(row => row.platform === target);
  for (const row of rows) {
    const card = document.createElement('div');
    card.className = 'download-card';
    const text = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = (row.channel === 'pilot' ? '试用版 ' : '稳定版 ') + row.version;
    const detail = document.createElement('p');
    detail.textContent = [Math.ceil(row.bytes / 1048576) + ' MB', target.startsWith('linux') ? 'Ubuntu 22.04 或 24.04 · systemd 用户服务' : target.startsWith('darwin') ? 'macOS 14 或更高版本' : 'Windows 11', row.publishedAt?.slice(0,10), 'Fribench 签名清单'].filter(Boolean).join(' · ');
    const link = document.createElement('a');
    link.href = row.path;
    link.textContent = '下载安装包 ↓';
    text.append(title, detail); card.append(text, link); results.append(card);
  }
  if (rows.length) {
    const help = document.createElement('details');
    help.className = 'requirements';
    const summary = document.createElement('summary');
    summary.textContent = '安装与卸载';
    const install = document.createElement('p');
    const remove = document.createElement('p');
    if (target.startsWith('darwin')) {
      install.textContent = '在「关于本机」查看芯片型号。打开 DMG，把 Connector 拖到个人应用程序目录（~/Applications），再打开并登录。';
      remove.textContent = '卸载时，打开 Connector，在屏幕顶部的应用菜单选「卸载 Fribench Connector…」。';
    } else if (target.startsWith('linux')) {
      install.textContent = '解压安装包，在 fribench-connector 目录运行 sh install.sh，再运行 ~/.local/bin/fribench-connector login。';
      remove.textContent = '卸载只需运行 ~/.local/bin/fribench-connector uninstall。';
    } else {
      install.textContent = '打开安装包，按提示安装。首次使用请点击「登录 Fribench」。';
      remove.textContent = '从 Windows 设置 → 应用 → 已安装的应用，找到 Fribench Codex Connector，选择「卸载」。';
    }
    help.append(summary, install, remove);
    results.append(help);
  }
  if (!windows && !rows.length) {
    const note = document.createElement('p');
    note.textContent = failed ? '暂时无法读取安装包，请刷新重试。' : needsLogin ? '请先登录 Fribench，查看此账号可下载的版本。' : '此系统目前没有已开放的安装包。';
    results.append(note);
  }
}
document.getElementById('platform-picker').hidden = false;
document.getElementById('phone-tip').hidden = !mobile;
if (mobile || mac || linux) {
  const prompt = new Option(mobile ? '选择要连接的电脑' : mac ? '选择 Mac 芯片（见「关于本机」）' : '选择 Ubuntu 处理器架构', '');
  prompt.disabled = true;
  platforms.prepend(prompt);
  platforms.value = '';
  // Safari can report MacIntel even on Apple Silicon. Only select an architecture the browser confirms.
  if (!mobile && navigator.userAgentData?.getHighEntropyValues) {
    navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness']).then(({ architecture, bitness }) => {
      if (manuallySelected || bitness !== '64' || !['arm', 'x86'].includes(architecture)) return;
      platforms.value = (mac ? 'darwin-' : 'linux-') + (architecture === 'arm' ? 'arm64' : 'x64');
      renderPlatform();
    }).catch(() => {});
  }
}
document.getElementById('copy-url').addEventListener('click', async event => {
  try { await navigator.clipboard.writeText(location.origin + '/download'); event.target.textContent = '已复制'; }
  catch { event.target.textContent = location.origin + '/download'; }
});
platforms.addEventListener('change', () => {
  manuallySelected = true;
  renderPlatform();
});
fetch('/api/releases/catalog', { cache: 'no-store' }).then(async response => {
  if (response.status === 401) needsLogin = true;
  else if (response.ok) releases = (await response.json()).items;
  else failed = true;
}).catch(() => { failed = true; }).finally(renderPlatform);
renderPlatform();
