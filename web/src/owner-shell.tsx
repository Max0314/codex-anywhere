import {ConnectorUpdates, notices} from './connector-updates';
import {NetworkDiagnostics} from './network-diagnostics';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { prepareAccountIdentity, type BrowserAccount } from './device-identity';
import { BrandIcon } from './brand-icon';
import { AccessCheck } from './access-check';

type Recovery = {receivedAt:number;completed:number|null;healthy:number|null;phase:string;state:string;action:string;route:string;connector:string};
const recoveryText:Record<string,string>={ok:'正常',network:'外网连接异常',routing:'分流异常',connector:'远控异常',login:'需要登录',model:'模型请求异常',budget:'等待下一次模型复测',subscription:'订阅待检查',desktop:'桌面待检查',monitor:'巡检异常',unknown:'待核实',web:'网页探测异常',
  observe:'观察',waiting:'等待恢复',reconnect:'重连远控',route:'修复分流',switch:'试选节点',refresh:'更新订阅',restart:'尝试重启',attention:'需要处理',rollback:'回滚',
  ready:'就绪',disconnected:'中转断开',needs_login:'需要登录',waiting_for_desktop:'等待桌面',ipc_unavailable:'本机接口无响应',not_installed:'未安装',maintenance:'维护中',direct:'直连',proxied:'经代理',unverified:'待验证'};
function RecoveryStatus({report}:{report:Recovery}) {
  const now=Date.now()/1000;
  const format=(time:number|null)=>time?new Date(time*1000).toLocaleString():'暂无记录';
  const issue=now-report.receivedAt>600?'电脑心跳已中断':!report.completed || now-report.completed>600?'巡检完成心跳已超时':
    report.phase==='error'?'最近一轮巡检失败':recoveryText[report.state]||'待核实';
  return <><small role="status">{issue} · 远控{recoveryText[report.connector]} · {recoveryText[report.route]}</small>
    <small>中转收到 {format(report.receivedAt)} · 巡检完成 {format(report.completed)}</small>
    <small>最近正常 {format(report.healthy)} · 最近动作 {recoveryText[report.action]}</small></>;
}
function OwnerIcon({ name }: { name: "download" | "devices" | "account" | "system" | "light" | "dark" | "close" }) {
  const paths = {
    download: <><path d="M12 3v12m-4-4 4 4 4-4" /><path d="M5 15v5h14v-5" /></>,
    devices: <><rect x="3" y="4" width="14" height="11" rx="2" /><path d="M7 20h7m-4-5v5" /><rect x="17" y="11" width="5" height="10" rx="1" /></>,
    account: <><circle cx="12" cy="8" r="3" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>,
    system: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></>,
    light: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1" /></>,
    dark: <path d="M20.5 13.2A9 9 0 0 1 10.8 3.5a9 9 0 1 0 9.7 9.7Z" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
}

export function OwnerShell({ children }: { children: (account?: BrowserAccount) => ReactNode }) {
  const [access, setAccess] = useState<
    "loading" | "ready" | "login" | "denied" | "revoked" | "error"
  >("loading");
  const accessRef = useRef(access);
  const [account, setAccount] = useState<BrowserAccount>();
  const accountRef = useRef<BrowserAccount | undefined>(undefined);
  const [checkingVisible, setCheckingVisible] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const verifying = useRef(false);
  const accountMode = Boolean(window.__CODEX_ANYWHERE_CONFIG__?.multiAccount);
  const [checks] = useState(() => new AccessCheck());
  const [updateTab,setUpdateTab]=useState<'devices'|'updates'|'admin'|'network'>('devices');
  const [admin,setAdmin]=useState(false);
  const [notice,setNotice]=useState('');
  const [dismissed,setDismissed]=useState('');
  const deviceRequests = useRef(0);
  const [devices, setDevices] = useState<any[] | null>(null);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (access !== "ready") return;
    const timer = setInterval(() => {
      const target = document.getElementById("owner-tools-slot");
      if (target) {
        setToolbarTarget(target);
        clearInterval(timer);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [access, account?.key]);
  // Only the status-bar surface needs a fresh paint, not the app or its scroll position.
  const [phoneInset, setPhoneInset] = useState('');
  const [theme, setTheme] = useState(
    () => { try { return localStorage.getItem("bridge.theme") || "system"; } catch { return "system"; } },
  );
  async function check(onRestore = false, changed = false) {
    const unavailable = () => {
      if (verifying.current && accountRef.current && accessRef.current === 'ready') {
        setRestoreFailed(true);
        return;
      }
      apply((!accountMode || accountRef.current) && accessRef.current === 'ready' ? 'ready' : 'error');
    };
    const apply = (next: typeof access) => {
      verifying.current = false;
      setRestoreFailed(false);
      accessRef.current = next;
      setAccess(next);
      setCheckingVisible(false);
      if(next !== 'ready'){ deviceRequests.current++; setDevices(null); setToolbarTarget(null); accountRef.current = undefined; setAccount(undefined); }
    };
    const attempt = checks.begin(onRestore, changed, unavailable);
    if (!attempt) return;
    const { signal } = attempt;
    if (onRestore) {
      verifying.current = true;
      setCheckingVisible(true);
      setRestoreFailed(false);
    }
    try {
      const r = await fetch("/api/access", { cache: "no-store", signal });
      if (signal.aborted) return;
      if (r.ok) {
        if (accountMode) {
          const profile = await r.json();
          if (!/^[a-zA-Z0-9_-]{43}$/.test(profile.accountKey)) throw Error('account_invalid');
          if (signal.aborted) return;
          setAdmin(profile.updateAdmin===true);
          setNotice(profile.updateNotice||'');
          if (accountRef.current?.key !== profile.accountKey) {
            setUpdateTab('devices');setDismissed('');
            setCheckingVisible(true);
            deviceRequests.current++;
            setDevices(null);
            setToolbarTarget(null);
            accountRef.current = undefined;
            setAccount(undefined);
            setAccess('loading');
            const identity = await prepareAccountIdentity(profile.accountKey, profile.migrateLegacyBrowser === true, signal);
            if (signal.aborted) return;
            const next = { key: profile.accountKey, migrateLegacy: profile.migrateLegacyBrowser === true, identity };
            accountRef.current = next;
            setAccount(next);
            try {
              if (localStorage.getItem('bridge.account.current') !== next.key)
                localStorage.setItem('bridge.account.current', next.key);
            } catch { /* focus and periodic identity checks remain available */ }
          }
        }
        apply('ready');
      }
      else if(r.status === 401) apply('login');
      else if(r.status === 403){ const detail = await r.json().catch(() => ({})); if (!signal.aborted) apply(detail.error === 'device_revoked' ? 'revoked' : 'denied'); }
      else unavailable();
    } catch {
      if (!signal.aborted) unavailable();
    } finally {
      attempt.finish();
    }
  }
  useEffect(() => {
    void check();
    const accountChange = () => {if(document.visibilityState==='visible')void check()};
    const checkVisible = (event?: Event) => {
      if (document.visibilityState !== 'visible') {
        checks.cancel();
        return;
      }
      void check(accountMode, event?.type === 'storage' || event?.type === 'fribench:account-change');
    };
    const notifyTabs = (event: StorageEvent) => {
      if (event.key === 'bridge.account.current' && event.newValue !== accountRef.current?.key) checkVisible(event);
    };
    const timer = setInterval(accountChange, 10000);
    window.addEventListener('storage', notifyTabs);
    window.addEventListener("fribench:account-change", checkVisible);
    const pageShow = (event: PageTransitionEvent) => { if (event.persisted) checkVisible(); };
    window.addEventListener("pageshow", pageShow);
    window.addEventListener('online', checkVisible);
    document.addEventListener("visibilitychange", checkVisible);
    return () => {
      checks.cancel();
      clearInterval(timer);
      window.removeEventListener("storage", notifyTabs);
      window.removeEventListener("fribench:account-change", checkVisible);
      window.removeEventListener("pageshow", pageShow);
      window.removeEventListener('online', checkVisible);
      document.removeEventListener("visibilitychange", checkVisible);
    };
  }, []);
  useLayoutEffect(() => {
    try { localStorage.setItem("bridge.theme", theme); } catch { /* keep the in-page theme */ }
    const media = matchMedia("(prefers-color-scheme: dark)");
    const standalone = matchMedia("(display-mode: standalone)");
    let frame = 0;
    const apply = () => {
      const phone = /iPhone/i.test(navigator.userAgent) &&
        (standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
      const dark = theme === "dark" || (theme === "system" && media.matches);
      const scheme = dark ? "dark" : "light";
      const color = dark ? "#212121" : "#ffffff";
      const root = document.documentElement;
      root.dataset.theme = scheme;
      root.style.colorScheme = scheme;
      root.style.backgroundColor = color;
      document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
      root.toggleAttribute("data-iphone-standalone", phone);
      setPhoneInset(phone ? color : '');
      // On Home Screen the previous drawer layer can still be composited when
      // the meta element changes. Publish the tint after the new inset is mounted.
      cancelAnimationFrame(frame);
      const publish = () => {
        const previous = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        if (!phone && previous?.content === color) return;
        const meta = document.createElement("meta");
        meta.name = "theme-color";
        meta.content = color;
        if (previous) previous.replaceWith(meta);
        else document.head.append(meta);
      };
      if (phone) frame = requestAnimationFrame(publish);
      else publish();
    };
    apply();
    media.addEventListener("change", apply);
    standalone.addEventListener("change", apply);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", apply);
      standalone.removeEventListener("change", apply);
      document.documentElement.removeAttribute("data-iphone-standalone");
    };
  }, [theme]);
  const [deviceError,setDeviceError]=useState(false);
  const deviceDialogOpen=devices!==null;
  useEffect(()=>{
    if(!deviceDialogOpen)return;
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void listDevices();},30000);
    return ()=>{clearInterval(timer);deviceRequests.current++;};
  },[deviceDialogOpen]);
  async function listDevices() {
    const sequence = ++deviceRequests.current;
    if(accessRef.current !== 'ready') return;
    const key = accountRef.current?.key;
    try {
    const response = await fetch("/api/devices", { cache: "no-store", headers: key ? { "x-codex-account": key } : {} });
    if (response.ok) {
      const result = await response.json();
      if(sequence === deviceRequests.current && accessRef.current === 'ready' && key===accountRef.current?.key){setDeviceError(false);setDevices(result);}
    }else throw Error('unavailable');
    }catch{if(sequence===deviceRequests.current && accessRef.current==='ready' && key===accountRef.current?.key){setDeviceError(true);setDevices(previous=>previous??[]);}}
  }
  async function revoke(role: string, id: string) {
    const key = accountRef.current?.key;
    if (!confirm("撤销此设备的访问权限？")) return;
    const a = await fetch("/api/access", { cache: "no-store" }).then((r) =>
      r.json(),
    );
    if (accountMode && (a.accountKey !== key || accountRef.current?.key !== key)) return;
    const r = await fetch(`/api/devices/${role}/${id}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { "x-codex-account": key }) },
      body: JSON.stringify({ csrf: a.csrf }),
    });
    if (r.ok && key === accountRef.current?.key) await listDevices();
  }
  return (
    <>
      <div key={phoneInset} className="owner-theme-inset" aria-hidden="true" />
      {access === "ready" ? (
        <>{checkingVisible && <div className="login-shell owner-account-check" role="status">
          {restoreFailed ? <button type="button" onClick={()=>void check(true)}>连接暂不可用，点击重试</button> : '正在确认登录状态…'}
        </div>}<div inert={checkingVisible} aria-hidden={checkingVisible} className="owner-app-content">{children(account)}</div></>
      ) : (
        <main className="login-shell">
          <section className="login-card owner-login-card">
            <div className="owner-login-mark" aria-hidden="true"><BrandIcon /></div>
            <h1>Codex Anywhere</h1>
            <p>
              {access === "loading"
                ? "正在识别登录状态…"
                : access === "denied"
                  ? "此账号无权访问，请切换 Fribench 账号。"
                  : access === "revoked"
                    ? "此浏览器的访问权限已被撤销，请使用已授权设备检查设备管理。"
                  : access === "error"
                    ? "登录服务暂时不可用，请重试。"
                    : "登录 Fribench，连接你的电脑。"}
            </p>
            <a
              className="owner-login-button"
              href="/_fribench/auth/login?return_to=%2F"
            >
              登录 Fribench
            </a>
            <p>
              <a className="owner-download-link" href="/download"><OwnerIcon name="download" />下载 Windows 客户端</a>
            </p>
            {access === "error" && <button onClick={() => void check()}>重试</button>}
          </section>
        </main>
      )}
      {access === "ready" && !checkingVisible &&
        toolbarTarget &&
        createPortal(
          <nav className="owner-tools" aria-label="账号与客户端">
            <a className="owner-tool-row" href="/download"><OwnerIcon name="download" /><span>下载 Windows 客户端</span></a>
            <div className="owner-account-row">
              <a className="owner-tool-row" href={accountMode ? "/_fribench/auth/switch?return_to=%2F" : "/_fribench/auth/manage?return_to=%2F"}><OwnerIcon name="account" /><span>{accountMode ? "切换 Fribench 账号" : "Fribench 账号"}</span></a>
              <button className="owner-devices-button" title="管理设备" aria-label="管理设备" onClick={() => {setUpdateTab('devices'); void listDevices();}}><OwnerIcon name="devices" /></button>
            </div>
            <div className="owner-appearance"><span>外观</span><div role="group" aria-label="外观">
              {(["system", "light", "dark"] as const).map((value) => <button key={value} title={{system: "跟随系统", light: "浅色", dark: "深色"}[value]} aria-label={{system: "跟随系统", light: "浅色", dark: "深色"}[value]} aria-pressed={theme === value} onClick={() => setTheme(value)}><OwnerIcon name={value} /></button>)}
            </div></div>
          </nav>,
          toolbarTarget,
        )}
      {access==='ready'&&!checkingVisible&&!devices&&account&&notices[notice]&&notice!==dismissed&&(
        <div className="update-notice" role="status"><button onClick={()=>{setUpdateTab('updates');void listDevices();}}>{notices[notice]} ›</button>
          <button aria-label="关闭更新提示" onClick={()=>setDismissed(notice)}>×</button></div>
      )}
      {access === 'ready' && !checkingVisible && devices && (
        <div className="owner-dialog-backdrop" onClick={() => setDevices(null)}>
          <section className="owner-device-dialog" role="dialog" aria-modal="true" aria-labelledby="owner-devices-title" onClick={(event) => event.stopPropagation()}>
            <header><div><h2 id="owner-devices-title">已连接的设备</h2><p>管理电脑和浏览器的访问权限</p></div><button aria-label="关闭" onClick={() => setDevices(null)}><OwnerIcon name="close" /></button></header>
            {account&&<nav className="update-tabs" aria-label="设备管理">
              <button aria-pressed={updateTab==='devices'} onClick={()=>setUpdateTab('devices')}>设备</button>
              <button aria-pressed={updateTab==='updates'} onClick={()=>setUpdateTab('updates')}>客户端更新</button>
              {admin&&<button aria-pressed={updateTab==='admin'} onClick={()=>setUpdateTab('admin')}>发布管理</button>}
              {admin&&<button aria-pressed={updateTab==='network'} onClick={()=>setUpdateTab('network')}>网络诊断</button>}
            </nav>}
            {account&&admin&&updateTab==='network' ? <NetworkDiagnostics key={account.key} account={account.key}/> :
            account&&updateTab!=='devices' ? <ConnectorUpdates key={account.key+updateTab} account={account.key} admin={admin&&updateTab==='admin'}/> : <>
            {deviceError && <p role="alert">当前无法取得中转设备状态，请检查网络或账号登录。下方为最近取得的记录。</p>}
            <div className="owner-device-list">
            {devices.map((d) => (
              <div className="owner-device-row" key={d.role + d.id}>
                <OwnerIcon name={d.role === "connector" ? "system" : "devices"} />
                <span>
                  <strong>{d.label}</strong><small>{d.role === "connector" ? "电脑" : "浏览器"}</small>
                  {d.role==="connector" && d.recovery && <RecoveryStatus report={d.recovery}/>}
                </span>
                <button
                  disabled={d.revoked}
                  onClick={() => void revoke(d.role, d.id)}
                >
                  {d.revoked ? "已撤销" : "撤销"}
                </button>
              </div>
            ))}
            </div>
            </>}
          </section>
        </div>
      )}
    </>
  );
}
