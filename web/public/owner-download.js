document
  .getElementById("download")
  .addEventListener("click", async function () {
    const status = document.getElementById("status");
    try {
      const response = await fetch("/api/releases/stable", {
        cache: "no-store",
      });
      if (response.status === 401) {
        location.assign("/_fribench/auth/login?return_to=%2Fdownload");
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
      status.textContent =
        release.version +
        " · " +
        Math.ceil(release.bytes / 1048576) +
        " MB · SHA-256 " +
        release.sha256;
      location.assign(release.path);
    } catch {
      status.textContent = "暂时无法下载，请稍后重试。";
    }
  });

const platforms = document.getElementById('platform');
const results = document.getElementById('platform-results');
const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
let releases = [];
let needsLogin = false;
let failed = false;
function renderPlatform() {
  const target = platforms.value;
  const windows = target === 'win32-x64';
  document.getElementById('windows-stable').style.display = windows ? '' : 'none';
  document.getElementById('windows-help').hidden = !windows;
  results.replaceChildren();
  const rows = releases.filter(row => row.platform === target);
  for (const row of rows) {
    const card = document.createElement('div');
    card.className = 'download-card';
    const text = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = (row.channel === 'pilot' ? '试用版 ' : '稳定版 ') + row.version;
    const detail = document.createElement('p');
    detail.textContent = [Math.ceil(row.bytes / 1048576) + ' MB', target.startsWith('linux') ? 'Ubuntu 22.04 或 24.04 · systemd 用户服务' : target.startsWith('darwin') ? 'macOS 14 或更高版本' : 'Windows 11',row.publishedAt?.slice(0,10)].filter(Boolean).join(' · ');
    const link = document.createElement('a');
    link.href = row.path;
    link.textContent = '下载安装包 ↓';
    text.append(title, detail); card.append(text, link); results.append(card);
  }
  if (!windows && !rows.length) {
    const note = document.createElement('p');
    note.textContent = failed ? '暂时无法读取安装包，请刷新重试。' : needsLogin ? '请先登录 Fribench，查看此账号可下载的版本。' : '此系统目前没有已开放的安装包。';
    results.append(note);
  }
}
document.getElementById('platform-picker').hidden = false;
document.getElementById('phone-tip').hidden = !mobile;
if (!mobile && /Mac/i.test(navigator.platform)) platforms.value = 'darwin-arm64';
if (!mobile && /Linux/i.test(navigator.platform)) platforms.value = 'linux-x64';
document.getElementById('copy-url').addEventListener('click', async event => {
  try { await navigator.clipboard.writeText(location.origin + '/download'); event.target.textContent = '已复制'; }
  catch { event.target.textContent = location.origin + '/download'; }
});
platforms.addEventListener('change', renderPlatform);
fetch('/api/releases/catalog', { cache: 'no-store' }).then(async response => {
  if (response.status === 401) needsLogin = true;
  else if (response.ok) releases = (await response.json()).items;
  else failed = true;
}).catch(() => { failed = true; }).finally(renderPlatform);
renderPlatform();
