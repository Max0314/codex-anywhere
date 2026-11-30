import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { fileToBase64, prepareImageFile } from "./image-utils";
import { ImageSaveDialog } from "./image-save-dialog";
import { AccountQuota } from "./account-quota";
import { engineFailureText, type EngineFailure } from "../../src/shared/engine-error";
import {
  newOperationId,
  type EngineInfo,
  type EngineSession,
  type EngineSnapshot,
} from "../../src/shared/engines";
import type { BridgeRequest } from "./bridge-request-manager";
import "./engine-workspace.css";

type Snapshot = EngineSnapshot & {
  streamEpoch: string;
  revision: number;
  watermark: number;
};
type Operation = {
  status: string;
  failure?: EngineFailure;
  code?: string;
  sessionId?: string;
  draftId?: string;
};
export const engineLabel = {
  codex: "Codex",
  opencode: "OpenCode",
  claude: "Claude Code",
};
export function useEngineChoices(
  supported: boolean,
  request: BridgeRequest,
  scope: string,
  windows: boolean,
  online: boolean,
  refreshEpoch: number,
) {
  const [inventory, setInventory] = useState<{
    scope: string;
    items: EngineInfo[];
    windows: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<{
    scope: string;
    id: string;
    engine?: EngineInfo["engine"];
  } | null>(null);
  const [failedScope, setFailedScope] = useState("");
  useEffect(() => {
    let current = true;
    if (!online) return;
    if (supported)
      void request<{ items: EngineInfo[] }>("engine.list", {})
        .then((page) => {
          if (current) {
            setFailedScope("");
            setInventory({ scope, items: page.items, windows });
          }
        })
        .catch(() => { if (current) setFailedScope(scope); });
    else setInventory(null);
    return () => {
      current = false;
    };
  }, [supported, request, scope, online, windows, refreshEpoch]);
  const items =
    (supported || !online) && inventory?.scope === scope ? inventory.items : [];
  windows = inventory?.scope === scope ? inventory.windows : windows;
  const installed=items.filter(item=>item.installed);
  const choices = installed.length || windows ? installed : items;
  const defaultId = windows
    ? "desktop"
    : choices.find((v) => v.installed)?.instanceId ||
      choices[0]?.instanceId ||
      "";
  const candidate = selection?.scope === scope ? selection.id : defaultId;
  const selected =
    choices.find((item) => item.instanceId === candidate) ||
    (selection?.scope === scope ? choices.find((item) => item.engine === selection.engine) : undefined) ||
    (!windows ? choices.find((x) => x.instanceId === defaultId) : undefined);
  const selector =
    choices.length && (windows || choices.length > 1) ? (
      <label className="engine-picker">
        编程工具
        <select
          value={selected?.instanceId || "desktop"}
          onChange={(e) => setSelection({ scope, id: e.target.value, engine: choices.find(item => item.instanceId === e.target.value)?.engine })}
        >
          {windows && <option value="desktop">Codex</option>}
          {choices.map((item) => (
            <option key={item.instanceId} value={item.instanceId}>
              {engineLabel[item.engine]}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return { selected, selector, failed: failedScope === scope };
}
let epochSequence = Date.now();
export function EngineWorkspace({
  info,
  request,
  scope,
  back,
  deviceName,
  chooseDevice,
  eventBus,
  online,
}: {
  info: EngineInfo;
  request: BridgeRequest;
  scope: string;
  back: () => void;
  deviceName:string;
  chooseDevice:()=>void;
  eventBus: EventTarget;
  online: boolean;
}) {
  const [sessions, setSessions] = useState<EngineSession[]>([]),
    [next, setNext] = useState<string>();
  const viewKey = "bridge.engine.view." + JSON.stringify([scope, info.instanceId]);
  const [id, setId] = useState(() => sessionStorage.getItem(viewKey) || ""),
    [snap, setSnap] = useState<Snapshot | null>(null);
  const [creating, setCreating] = useState(false),
    [cwd, setCwd] = useState("");
  const [text, setText] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [unresolved, setUnresolved] = useState(""),
    [refresh, setRefresh] = useState(0);
  const [listOpen, setListOpen] = useState(!id);
  const history = useRef<HTMLDivElement>(null);
  const lastView = useRef("");
  const followLatest = useRef(true);
  const prependHeight = useRef(0);
  const [earlier, setEarlier] = useState<Snapshot["items"]>([]);
  const [olderPage, setOlderPage] = useState<{ cursor?: string } | null>(null);
  const live = useRef(true),
    currentId = useRef(id);
  currentId.current = id;
  const call = useCallback(
    <T,>(action: string, p: Record<string, unknown> = {}) => {
      if (!live.current) return Promise.reject(Error("selection_changed"));
      return request<T>("engine." + action, {
        engine: info.engine,
        instanceId: info.instanceId,
        ...p,
      });
    },
    [request, info.engine, info.instanceId],
  );
  const quotaRequest: BridgeRequest = useCallback(<T,>() => call<T>("quota"), [call]);
  const key = "bridge.engine." + JSON.stringify([scope, info.instanceId, id]);
  useLayoutEffect(() => {
    const panel = history.current;
    if (!panel || !snap || snap.session.id !== id || listOpen) return;
    if (lastView.current !== key) {
      const saved = sessionStorage.getItem(key + ".scroll");
      panel.scrollTop = saved === null ? panel.scrollHeight : Number(saved);
      lastView.current = key;
    } else if (prependHeight.current) {
      panel.scrollTop += panel.scrollHeight - prependHeight.current;
    } else if (followLatest.current) panel.scrollTop = panel.scrollHeight;
    prependHeight.current = 0;
  }, [snap, earlier, listOpen, id, key]);
  const pendingKey = "bridge.op." + JSON.stringify([scope, info.instanceId]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    setText(sessionStorage.getItem(key) || "");
  }, [key]);
  useEffect(() => {
    setUnresolved(sessionStorage.getItem(pendingKey) || "");
  }, [pendingKey]);
  useEffect(() => {
    let mounted = true;
    if (online && info.installed)
      void call<{ items: EngineSession[]; nextCursor?: string }>("sessions")
        .then((r) => {
          if (mounted) {
            setSessions(r.items);
            setNext(r.nextCursor);
          }
        })
        .catch(() => {
          if (mounted) setError("读取会话失败，请检查电脑上的工具。");
        });
    return () => {
      mounted = false;
    };
  }, [call, online, refresh, info.installed]);
  useEffect(() => {
    if (!id || !online) return;
    let mounted = true,
      pending = false,
      dirty = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    const epoch = ++epochSequence;
    const load = async () => {
      if (!mounted || pending) {
        dirty = true;
        return;
      }
      pending = true;
      dirty = false;
      try {
        const latest = await call<Snapshot>("read", { sessionId: id });
        if (mounted) setSnap(latest);
      } catch {
        if (mounted) setError("会话同步失败，请重试。");
      } finally {
        pending = false;
        if (mounted && dirty) schedule();
      }
    };
    const schedule = () => {
      dirty = true;
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          void load();
        }, 160);
    };
    const event = (ev: Event) => {
      const v = (ev as CustomEvent).detail;
      if (
        v.instanceId === info.instanceId &&
        v.sessionId === id &&
        v.selectionEpoch === epoch
      ) {
        if (v.kind === "error") setError(v.detail || "电脑上的任务执行失败");
        schedule();
      }
    };
    eventBus.addEventListener("update", event);
    void call("subscribe", { sessionId: id, selectionEpoch: epoch })
      .then(load)
      .catch(() => {
        if (mounted) setError("无法订阅此会话");
      });
    const visible = () => {
      if (!document.hidden) schedule();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      mounted = false;
      clearTimeout(timer);
      eventBus.removeEventListener("update", event);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, call, eventBus, online, info.instanceId, refresh]);
  const open = (session: string) => {
    sessionStorage.setItem(viewKey, session);
    lastView.current = "";
    prependHeight.current = 0;
    setId(session);
    setEarlier([]);
    setOlderPage(null);
    setSnap(null);
    setError("");
    setCreating(false);
    setListOpen(false);
  };
  async function write(action: string, p: Record<string, unknown>) {
    const opId = newOperationId();
    sessionStorage.setItem(pendingKey, opId);
    setUnresolved(opId);
    const r = await call<Operation>(action, { ...p, opId });
    if (r.status === "unknown" || r.status === "pending")
      throw Error("发送结果待核对，请先查看会话记录。");
    sessionStorage.removeItem(pendingKey);
    setUnresolved("");
    if (r.status !== "accepted")
      throw Error(
        r.code === "revision_conflict"
          ? "会话状态已改变，请重新确认。"
          : engineFailureText(r.failure || { code: r.code || r.status }),
      );
    return r;
  }
  async function act(fn: () => Promise<void>, reload = true) {
    if (busy || !online) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (live.current) setError((e as Error).message);
    } finally {
      if (live.current) {
        setBusy(false);
        if (reload) setRefresh((n) => n + 1);
      }
    }
  }
  const target = {
    sessionId: id,
    expectedRevision: snap?.revision,
    streamEpoch: snap?.streamEpoch,
  };
  const [photo, setPhoto] = useState<File>();
  const [checkedUnknown, setCheckedUnknown] = useState("");
  const [viewing, setViewing] = useState<File>();
  useEffect(() => setViewing(undefined), [id]);
  const provisional = useRef<{
    cwd: string;
    sessionId?: string;
    draftId?: string;
  } | null>(null);
  useEffect(() => {
    setPhoto(undefined);
    provisional.current = null;
  }, [key]);
  const send = async () => {
    if ((!text.trim() && !photo) || unresolved) return;
    const value = text,
      previousKey = key;
    async function message(targetSession: {
      sessionId?: string;
      draftId?: string;
    }) {
      if (!photo) return { text: value };
      const prepared = await prepareImageFile(photo);
      const input = prepared.file;
      const { handle } = await call<{ handle: string }>("image.upload", {
        ...targetSession,
        image: {
          name: input.name,
          mimeType: input.type,
          size: input.size,
          data: await fileToBase64(input),
        },
      });
      return { text: value, imageHandle: handle };
    }
    if (creating) {
      let first = provisional.current;
      if (!first || first.cwd !== cwd) {
        first = { cwd, ...(await write("create", { cwd })) };
        provisional.current = first;
      }
      let result;
      if (first.draftId)
        result = await write("send", {
          draftId: first.draftId,
          ...(await message({ draftId: first.draftId })),
        });
      else {
        const fresh = await call<Snapshot>("read", {
          sessionId: first.sessionId,
        });
        result = await write("send", {
          sessionId: first.sessionId,
          expectedRevision: fresh.revision,
          streamEpoch: fresh.streamEpoch,
          ...(await message({ sessionId: first.sessionId })),
        });
      }
      if (result.sessionId) open(result.sessionId);
    } else
      await write("send", { ...target, ...(await message({ sessionId: id })) });
    setPhoto(undefined);
    provisional.current = null;
    sessionStorage.removeItem(previousKey);
    setText("");
  };
  const projects = new Map<string, EngineSession[]>();
  for (const session of sessions) {
    const project = session.cwd || "其他会话";
    const rows = projects.get(project);
    if (rows) rows.push(session);
    else projects.set(project, [session]);
  }
  return (
    <section className="engine-work" aria-label={engineLabel[info.engine]}>
      <header>
        <button onClick={back}>侧栏</button>
        <div className="engine-heading">
          <strong title={info.version}>{engineLabel[info.engine]}</strong>
          <button type="button" className="owner-pc-trigger" title={deviceName} aria-label="切换电脑" aria-haspopup="dialog" onClick={chooseDevice}><span className="owner-pc-badge"><span className="owner-pc-name">{deviceName}</span></span></button>
          {info.engine==="codex" && <AccountQuota environmentId={scope+info.instanceId} online={online} executionState={snap?.runId?"running":"idle"} statusText={snap?.runId?"正在执行":"就绪"} request={quotaRequest}/>}
          {info.engine!=="codex" && snap?.runId && (
            <span
              role="status"
              aria-label="正在执行"
              className="engine-running"
            />
          )}
        </div>
        <button
          onClick={() => {
            setListOpen(true);
            lastView.current = "";
            sessionStorage.removeItem(viewKey);
            setCreating(false);
          }}
        >
          会话列表
        </button>
      </header>
      {!online && <p role="status">正在重新连接电脑…</p>}
      {error && <p role="alert">{error}</p>}
      {unresolved && !busy && (
        <div role="status">
          上次操作待核对。
          <button
            onClick={() =>
              void act(async () => {
                const r = await call<Operation>("operation.read", {
                  opId: unresolved,
                });
                if (r.status === "pending") {
                  setError("电脑仍在处理");
                  return;
                }
                if (r.status === "unknown") {
                  if (checkedUnknown !== unresolved) {
                    setCheckedUnknown(unresolved);
                    setError(
                      "未能从工具历史确认这次发送。请先查看会话记录，再决定是否解除等待。",
                    );
                    return;
                  }
                  await call("operation.resolve", {
                    opId: unresolved,
                    decision: "acknowledge",
                  });
                  setError("已记录核对，请查看对话后决定是否再次发送。");
                }
                if (r.sessionId) open(r.sessionId);
                sessionStorage.removeItem(pendingKey);
                setUnresolved("");
              })
            }
          >
            {checkedUnknown === unresolved
              ? "我已查看记录，解除等待"
              : "核对结果"}
          </button>
        </div>
      )}
      {info.reason && <p role="status">{info.reason}</p>}
      {listOpen ? (
        <div className="engine-list">
          <button
            disabled={!info.writable || !online || busy}
            onClick={() => {
              setId("");
              setSnap(null);
              setCreating(true);
              setListOpen(false);
              setError("");
            }}
          >
            ＋ 新建会话
          </button>
          {[...projects].map(([project, rows]) => (
            <section className="engine-project" key={project}>
              <h3 title={project}>{project}</h3>
              {rows.map(s => <button key={s.id} onClick={() => open(s.id)}>{s.title}</button>)}
            </section>
          ))}
          {next && (
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const r = await call<{
                    items: EngineSession[];
                    nextCursor?: string;
                  }>("sessions", { cursor: next });
                  setSessions((v) => [
                    ...new Map(
                      [...v, ...r.items].map((s) => [s.id, s]),
                    ).values(),
                  ]);
                  setNext(r.nextCursor);
                }, false)
              }
            >
              更多会话
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="engine-history" ref={history} onScroll={event => {
            const panel = event.currentTarget;
            followLatest.current = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 32;
            if (snap && id) sessionStorage.setItem(key + ".scroll", String(panel.scrollTop));
          }}>
            {creating ? (
              <label>
                项目目录
                <input
                  value={cwd}
                  list="engine-projects"
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="输入电脑上的完整目录"
                />
                <datalist id="engine-projects">
                  {[...new Set(sessions.map((s) => s.cwd))].map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </label>
            ) : (
              <h2>{snap?.session.title || "正在读取会话…"}</h2>
            )}
            {snap && (olderPage ? olderPage.cursor : snap.nextCursor) && (
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const page = await call<Snapshot>("read", {
                      sessionId: id,
                      cursor: olderPage ? olderPage.cursor : snap.nextCursor,
                    });
                    if (currentId.current === id) {
                      prependHeight.current = history.current?.scrollHeight || 0;
                      setEarlier((v) => [...page.items, ...v]);
                      setOlderPage({ cursor: page.nextCursor });
                    }
                  }, false)
                }
              >
                查看更早的消息
              </button>
            )}
            {snap &&
              [
                ...new Map(
                  [...earlier, ...snap.items].map((m) => [m.id, m]),
                ).values(),
              ].map((m) => (
                <article key={m.id} data-role={m.role}>
                  {m.text}
                  {m.image && (
                    <button
                      onClick={() =>
                        void act(async () => {
                          const res = await call<{
                            data: string;
                            mime: string;
                            name: string;
                          }>("image.read", { sessionId: id, itemId: m.image });
                          if (currentId.current === id)
                            setViewing(
                              new File(
                                [
                                  Uint8Array.from(atob(res.data), (c) =>
                                    c.charCodeAt(0),
                                  ),
                                ],
                                res.name,
                                { type: res.mime },
                              ),
                            );
                        }, false)
                      }
                    >
                      查看图片
                    </button>
                  )}
                </article>
              ))}
            {!!snap?.subagents?.length && (
              <details>
                <summary>子 Agent · {snap.subagents.length}</summary>
                {snap.subagents.map((s) => (
                  <p key={s}>{s}</p>
                ))}
              </details>
            )}
            {viewing && (
              <ImageSaveDialog
                file={viewing}
                onClose={() => setViewing(undefined)}
              />
            )}
            {snap?.approvals.map((a) => (
              <div key={a.id}>
                {a.label}{" "}
                {([true, false] as const).map((allow) => (
                  <button
                    disabled={busy || !!unresolved}
                    key={String(allow)}
                    onClick={() =>
                      void act(async () => {
                        await write("decide", {
                          ...target,
                          approvalId: a.id,
                          allow,
                        });
                      })
                    }
                  >
                    {allow ? "允许一次" : "拒绝"}
                  </button>
                ))}
              </div>
            ))}
            {snap?.canStop && snap.runId && (
              <button
                disabled={busy || !!unresolved}
                onClick={() =>
                  void act(async () => {
                    await write("stop", { ...target, runId: snap.runId });
                  })
                }
              >
                停止当前任务
              </button>
            )}
            {snap?.runId && !snap.canStop && <small>如需停止，请在电脑端操作。</small>}
          </div>
          {creating || snap?.canSend ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act(send);
              }}
            >
              <label className="engine-image-input">
                {photo ? photo.name : "添加图片"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy}
                  onChange={(e) => setPhoto(e.target.files?.[0])}
                />
              </label>
              {photo && (
                <button
                  type="button"
                  aria-label="移除图片"
                  disabled={busy}
                  onClick={() => setPhoto(undefined)}
                >
                  ×
                </button>
              )}
              <textarea
                aria-label="消息"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  sessionStorage.setItem(key, e.target.value);
                }}
                placeholder="给当前会话发送消息…"
              />
              <button
                disabled={
                  busy ||
                  !online ||
                  !info.writable ||
                  !!unresolved ||
                  (!text.trim() && !photo)
                }
              >
                发送
              </button>
            </form>
          ) : (
            snap?.canFork && (
              <button
                disabled={busy || !!unresolved || !info.writable}
                onClick={() =>
                  void act(async () => {
                    const fork = await write("fork", target);
                    if (fork.sessionId) open(fork.sessionId);
                  })
                }
              >
                从这里新建会话
              </button>
            )
          )}
        </>
      )}
    </section>
  );
}
