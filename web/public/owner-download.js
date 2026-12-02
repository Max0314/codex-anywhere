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
fetch("/api/releases/windows-info", { cache: "no-store" }).then(async response => {
  if (!response.ok) return;
  const info = await response.json();
  if (typeof info.version !== "string" || !Number.isSafeInteger(info.bytes) || info.bytes <= 0) return;
  const versionLabel = document.getElementById("windows-version");
  versionLabel.textContent = `${info.version} · ${(info.bytes / 1048576).toFixed(1)} MiB`;
  versionLabel.hidden = false;
  windowsUnsigned = info.windowsPublisherSigned === false;
  windowsSignature.hidden = !windowsUnsigned || !systems.win32.checked;
}).catch(() => {});

const systems = Object.fromEntries(
  [...document.querySelectorAll('input[name="system"]')].map(input => [input.value, input]),
);
const chips = {
  darwin: document.getElementById('darwin-options'),
  linux: document.getElementById('linux-options'),
};
const results = document.getElementById('platform-results');
const windowsStable = document.getElementById('windows-stable');
const setupGuide = document.getElementById('setup-guide');
const setupInstall = document.getElementById('setup-install');
const setupSignIn = document.getElementById('setup-sign-in');
const setupUninstall = document.getElementById('setup-uninstall');
const windowsSignature = document.getElementById('windows-signature');
const downloadAccount = document.getElementById('download-account');
const downloadLogin = document.getElementById('download-login');
const browserSignIn = '打开 Connector，点击「登录 Fribench」，然后在浏览器中确认。';
const setupCopy = {
  win32: {
    install: '在电脑上打开下载的安装包，按提示完成安装。',
    signIn: browserSignIn,
    uninstall: '打开 Windows 设置 → 应用 → 已安装的应用，找到 Fribench Codex Connector 并卸载。',
  },
  darwin: {
    install: '打开下载的 DMG，将 Connector 拖入个人应用程序文件夹（~/Applications）。',
    signIn: browserSignIn,
    uninstall: '打开 Connector，在屏幕顶部的应用菜单中选择「卸载 Fribench Connector…」。',
  },
  linux: {
    install: '解压安装包，在 fribench-connector 目录运行 sh install.sh。',
    signIn: '运行 ~/.local/bin/fribench-connector login，在浏览器中确认。',
    uninstall: '在终端运行 ~/.local/bin/fribench-connector uninstall。',
  },
};
const mac = /Mac/i.test(navigator.platform);
const linux = /Linux/i.test(navigator.platform);
const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (mac && navigator.maxTouchPoints > 1);
const returnUrl = new URL(location.href);
const resumeWindows = returnUrl.searchParams.get('start') === 'windows';
const savedTarget = [...document.querySelectorAll('.chip-options input')].find(input =>
  input.value === returnUrl.searchParams.get('platform'),
);
let manuallySelected = false;
let releases = [];
let catalogStatus = 'loading';
let windowsUnsigned = false;

function renderPlatform() {
  const system = Object.values(systems).find(input => input.checked)?.value;
  const windows = system === 'win32';
  const target = windows ? 'win32-x64' : chips[system]?.querySelector('input:checked')?.value;
  const rows = target ? releases.filter(row => row.platform === target) : [];
  windowsStable.hidden = !windows;
  setupGuide.hidden = !windows && !rows.length;
  windowsSignature.hidden = !windows || !windowsUnsigned;
  downloadAccount.hidden = catalogStatus === 'ready';
  for (const [family, fieldset] of Object.entries(chips)) fieldset.hidden = family !== system;
  const loginReturn = !windows && target ? '/download?platform=' + target : '/download';
  downloadLogin.href = '/_fribench/auth/login?return_to=' + encodeURIComponent(loginReturn);
  results.replaceChildren();
  if (!target) return;

  for (const row of rows) {
    const card = document.createElement('div');
    card.className = 'download-card';
    const text = document.createElement('div');
    const title = document.createElement('h2');
    title.textContent = (row.channel === 'pilot' ? '试用版 ' : '稳定版 ') + row.version;
    const detail = document.createElement('p');
    const requirement = system === 'linux' ? 'Ubuntu 22.04 或 24.04' :
      system === 'darwin' ? 'macOS 14 或更高版本' : 'Windows 11';
    detail.textContent = [
      (row.bytes / 1048576).toFixed(1) + ' MiB', requirement, row.publishedAt?.slice(0, 10),
    ].filter(Boolean).join(' · ');
    const link = document.createElement('a');
    link.className = 'download-action';
    link.href = row.path;
    link.textContent = '下载安装包 ↓';
    text.append(title, detail);
    card.append(text, link);
    results.append(card);
  }

  if (windows || rows.length) {
    const copy = setupCopy[system];
    setupInstall.textContent = copy.install;
    setupSignIn.textContent = copy.signIn;
    setupUninstall.textContent = copy.uninstall;
  }

  if (!windows && !rows.length) {
    const note = document.createElement('p');
    note.className = 'platform-status';
    note.textContent = {
      loading: '正在查询安装包…',
      unavailable: '暂时无法查询安装包，请刷新重试。',
      login: '登录后查看适用的安装包。',
      ready: '当前没有可下载的安装包。',
    }[catalogStatus];
    results.append(note);
  }
}

if (resumeWindows) {
  systems.win32.checked = true;
  returnUrl.searchParams.delete('start');
  history.replaceState(history.state, '', returnUrl);
  let pending = false;
  try {
    pending = sessionStorage.getItem(pendingKey) === 'windows';
    sessionStorage.removeItem(pendingKey);
  } catch {}
  if (pending) void startWindowsDownload(true);
} else if (savedTarget) {
  savedTarget.checked = true;
  systems[savedTarget.value.split('-')[0]].checked = true;
} else if (!mobile) {
  const detectedSystem = mac ? 'darwin' : linux ? 'linux' : 'win32';
  systems[detectedSystem].checked = true;
  if (chips[detectedSystem] && navigator.userAgentData?.getHighEntropyValues) {
    // Safari can report MacIntel on Apple Silicon. Only use an explicitly reported architecture.
    navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness']).then(({ architecture, bitness }) => {
      if (manuallySelected || bitness !== '64' || !['arm', 'x86'].includes(architecture)) return;
      const target = detectedSystem + (architecture === 'arm' ? '-arm64' : '-x64');
      chips[detectedSystem].querySelector('input[value="' + target + '"]').checked = true;
      renderPlatform();
    }).catch(() => {});
  }
}

document.getElementById('phone-tip').hidden = !mobile;
document.getElementById('copy-url').addEventListener('click', async event => {
  const button = event.currentTarget;
  const link = document.getElementById('copy-fallback');
  const url = location.origin + '/download';
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = '已复制';
    document.getElementById('copy-status').textContent = '下载链接已复制';
    link.hidden = true;
  } catch {
    link.href = url;
    link.textContent = url;
    link.hidden = false;
  }
});
for (const input of document.querySelectorAll('.connector-download input[type="radio"]')) {
  input.addEventListener('change', () => {
    manuallySelected = true;
    renderPlatform();
  });
}
fetch('/api/releases/catalog', { cache: 'no-store' }).then(async response => {
  if (response.status === 401) {
    catalogStatus = 'login';
    return;
  }
  if (!response.ok) throw Error();
  const catalog = await response.json();
  releases = catalog.items;
  catalogStatus = 'ready';
}).catch(() => { catalogStatus = 'unavailable'; }).finally(renderPlatform);
renderPlatform();
