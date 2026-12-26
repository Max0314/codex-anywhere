import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { clearPending, engineDraftKey, readPending, settleEngineDraft, type PendingEngineAction } from "./engine-drafts";
import { fileToBase64, prepareImageFile } from "./image-utils";
import { ImageViewer, type ImageViewerEntry } from "./image-save-dialog";
import { EngineImage } from "./engine-image";
import { useConversationScroll } from "./use-conversation-scroll";
import { JumpLatest } from "./jump-latest";
import { MessageMarkdown } from "./message-markdown";
import { TimelineNoticeMarker } from "./message-bubble";
import { ThreadReferenceContext } from "./thread-references";
import { hiddenInternalContext } from "./internal-context";
import { engineLabel } from "./engine-choices";
import { AccountQuota, quotaCacheKey } from "./account-quota";
import { engineFailureText, type EngineFailure } from "../../src/shared/engine-error";
import {
  newOperationId,
  type EngineInfo,
  type EngineSession,
  type EngineSnapshot,
} from "../../src/shared/engines";
import type { BridgeRequest, BridgeRequestOptions } from "./bridge-request-manager";
import "./engine-workspace.css";

type Snapshot = EngineSnapshot & {
  historyVersion?: string;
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
const stateLabel = {running:"进行中", completed:"已完成", approval:"待审批", failed:"执行失败", stopped:"已停止"};
function ClaudeSubagent({ sessionId, agentId, index, request, online, openImage }: {
  sessionId: string; agentId: string; index: number; online: boolean; openImage: (image: ImageViewerEntry) => void;
  request: <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
}) {
  const [page, setPage] = useState<{items:EngineSnapshot["items"]; nextCursor?:string}>();
  const [loading, setLoading] = useState(false), [error, setError] = useState("");
  const alive = useRef(false);
  useEffect(() => { alive.current=true; return () => { alive.current=false; }; }, []);
  async function load(cursor?: string) {
    if (loading || !online) return;
    setLoading(true); setError("");
    try {
      const result = await request<{items:EngineSnapshot["items"]; nextCursor?:string}>("subagent.read", {sessionId, agentId, cursor});
      if (alive.current) setPage(previous => ({ ...result, items: cursor ? [...(previous?.items || []), ...result.items] : result.items }));
    } catch { if (alive.current) setError("暂时无法读取子 Agent 记录。"); }
    finally { if (alive.current) setLoading(false); }
  }
  return <details className="engine-subagent" onToggle={e => { if (e.currentTarget.open && !page) void load(); }}>
    <summary>子 Agent {index+1}</summary>
    {page?.items.map(item => <article key={item.id} data-role={item.role}>
      {item.role === "assistant" ? <MessageMarkdown text={item.text}/> : item.text}
      {item.image && <EngineImage sessionId={sessionId} itemId={item.image} request={request} online={online} open={openImage}/>}
    </article>)}
    {page && !page.items.length && <small>还没有已保存的消息。</small>}
    {loading && <small role="status">正在读取…</small>}
    {error && <p role="status">{error}</p>}
    {(error || page?.nextCursor) && <button disabled={!online || loading} onClick={() => void load(page?.nextCursor)}>{error ? "重试" : "更多消息"}</button>}
  </details>;
}
let epochSequence = Date.now();

// Keep the existing per-session edit receipt, but only redraw the input when it changes.
function EngineMessageInput({ draftKey, disabled, hasPhoto }: {
  draftKey: string; disabled: boolean; hasPhoto: boolean;
}) {
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const text = sessionStorage.getItem(draftKey) || "";
  return <>
    <textarea
      aria-label="消息"
      value={text}
      onChange={event => {
        sessionStorage.setItem(draftKey, event.target.value);
        sessionStorage.setItem(draftKey + ".edit", newOperationId());
        redraw();
      }}
      placeholder="给当前会话发送消息…"
    />
    <button disabled={disabled || (!text.trim() && !hasPhoto)}>发送</button>
  </>;
}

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
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const activeActions = useRef(new Set<string>());
  const [listOpen, setListOpen] = useState(!id);
  const history = useRef<HTMLDivElement>(null);
  const historyContent = useRef<HTMLDivElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const [earlier, setEarlier] = useState<Snapshot["items"]>([]);
  const [olderPage, setOlderPage] = useState<{ cursor?: string } | null>(null);
  const live = useRef(true),
    currentId = useRef(id);
  currentId.current = id;
  const call = useCallback(
    <T,>(action: string, p: Record<string, unknown> = {}, options?: BridgeRequestOptions) => {
      if (!live.current) return Promise.reject(Error("selection_changed"));
      return request<T>("engine." + action, {
        engine: info.engine,
        instanceId: info.instanceId,
        ...p,
      }, options);
    },
    [request, info.engine, info.instanceId],
  );
  const quotaRequest: BridgeRequest = useCallback(<T,>(_action: string, _payload: Record<string, unknown>, options?: BridgeRequestOptions) =>
    call<T>("quota", {}, options), [call]);
  const quotaKey = quotaCacheKey(scope, info.instanceId);
  const key = engineDraftKey(scope, info.instanceId, id);
  const busy = activeActions.current.has(key);
  const currentView = useRef({ key, listOpen });
  currentView.current = { key, listOpen };
  const sameView = () => live.current && currentView.current.key === key && currentView.current.listOpen === listOpen;
  const reading = !listOpen && !!id && snap?.session.id === id;
  const viewport = useConversationScroll(history, historyContent, reading ? key : "", !reading, snap?.items, earlier);
  useLayoutEffect(() => {
    const panel = history.current;
    setBrowsing(false);
    if (!panel || !reading) return;
    const saved = sessionStorage.getItem(key + ".scroll");
    if (saved !== null && Number(saved) < panel.scrollHeight - panel.clientHeight - 2) {
      panel.scrollTop = Number(saved);
      viewport.pause(panel);
      setBrowsing(true);
    }
  }, [reading, key, viewport]);
  const latest = () => {
    if (history.current) viewport.latest(history.current);
    sessionStorage.removeItem(key + ".scroll");
    setBrowsing(false);
  };
  const pendingKey = key + ".pending";
  const unresolved = readPending(sessionStorage, pendingKey);
  const legacyKey = "bridge.op." + JSON.stringify([scope, info.instanceId]);
  const legacyOp = sessionStorage.getItem(legacyKey);
  const recoveryKey = listOpen ? legacyKey : pendingKey;
  const recovery = readPending(sessionStorage, recoveryKey);
  useEffect(() => {
    if (!online || !legacyOp) return;
    let active = true;
    void call<{ session?: string; action?: string }>("operation.read", { opId: legacyOp, locate: true }).then(result => {
      if (!active || typeof result.session !== "string" || sessionStorage.getItem(legacyKey) !== legacyOp) return;
      const slot = engineDraftKey(scope, info.instanceId, result.session) + ".pending";
      if (sessionStorage.getItem(slot)) return;
      sessionStorage.setItem(slot, JSON.stringify({ opId: legacyOp, action: result.action?.replace(/^engine\./, "") }));
      sessionStorage.removeItem(legacyKey);
      redraw();
    }).catch(() => { /* The original operation can still be checked from the list. */ });
    return () => { active = false; };
  }, [online, legacyOp, legacyKey, scope, info.instanceId, call]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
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
    let previous: Snapshot | undefined;
    let forceHistory = true;
    const load = async () => {
      if (!mounted || pending) {
        dirty = true;
        return;
      }
      pending = true;
      dirty = false;
      try {
        const knownHistory = forceHistory ? undefined : previous?.historyVersion;
        forceHistory = false;
        const page = await call<Snapshot | (Pick<Snapshot, "items" | "revision" | "watermark" | "streamEpoch" | "historyVersion"> & { partialOnly: true })>(
          "read", { sessionId: id, knownHistory },
        );
        if (mounted) {
          if ("partialOnly" in page) {
            if (!previous || page.historyVersion !== previous.historyVersion) {
              forceHistory = true;
              dirty = true;
              return;
            }
            previous = { ...previous, items: [...previous.items.filter(item => !item.partial), ...page.items],
              revision: page.revision, watermark: page.watermark, streamEpoch: page.streamEpoch };
          } else previous = page;
          setSnap(previous);
        }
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
      if (!document.hidden) { forceHistory = true; schedule(); }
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
    setId(session);
    setEarlier([]);
    setOlderPage(null);
    setSnap(null);
    setError("");
    setCreating(false);
    setListOpen(false);
  };
  async function write(action: string, p: Record<string, unknown>, draft?: Pick<PendingEngineAction, "submittedEdit" | "newSession">) {
    if (!live.current) throw Error("selection_changed");
    if (readPending(sessionStorage, pendingKey)) throw Error("请先核对这次操作。");
    const opId = newOperationId();
    sessionStorage.setItem(pendingKey, JSON.stringify({ opId, action, ...draft, cwd: action === "create" ? p.cwd : undefined }));
    if (live.current) redraw();
    const r = await call<Operation>(action, { ...p, opId });
    if (r.status === "unknown" || r.status === "pending")
      throw Error("发送结果待核对，请先查看会话记录。");
    if (!clearPending(sessionStorage, pendingKey, opId)) throw Error("这次操作已经核对。");
    if (live.current) redraw();
    if (r.status !== "accepted")
      throw Error(
        r.code === "revision_conflict"
          ? "会话状态已改变，请重新确认。"
          : engineFailureText(r.failure || { code: r.code || r.status }),
      );
    return r;
  }
  async function act(fn: () => Promise<void>, reload = true) {
    if (activeActions.current.has(key) || !online) return;
    activeActions.current.add(key);
    redraw();
    setError("");
    try {
      await fn();
    } catch (e) {
      if (sameView()) setError((e as Error).message);
    } finally {
      activeActions.current.delete(key);
      if (live.current) {
        redraw();
        if (reload && sameView()) setRefresh((n) => n + 1);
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
  const [viewing, setViewing] = useState<ImageViewerEntry>();
  useEffect(() => setViewing(undefined), [id]);
  useEffect(() => {
    setPhoto(undefined);
  }, [key]);
  const send = async () => {
    const value = sessionStorage.getItem(key) || "";
    if ((!value.trim() && !photo) || unresolved) return;
    const submittedEdit = sessionStorage.getItem(key + ".edit") || "";
    const submission = { submittedEdit, newSession: creating };
    let destination = key;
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
      const saved = sessionStorage.getItem(key + ".provisional");
      let first: { cwd: string; sessionId?: string; draftId?: string } | null = saved && JSON.parse(saved);
      if (!first || first.cwd !== cwd) {
        first = { cwd, ...(await write("create", { cwd })) };
        sessionStorage.setItem(key + ".provisional", JSON.stringify(first));
      }
      let result;
      if (first.draftId)
        result = await write("send", {
          draftId: first.draftId,
          ...(await message({ draftId: first.draftId })),
        }, submission);
      else {
        const fresh = await call<Snapshot>("read", {
          sessionId: first.sessionId,
        });
        result = await write("send", {
          sessionId: first.sessionId,
          expectedRevision: fresh.revision,
          streamEpoch: fresh.streamEpoch,
          ...(await message({ sessionId: first.sessionId })),
        }, submission);
      }
      if (result.sessionId) {
        destination = engineDraftKey(scope, info.instanceId, result.sessionId);
        if (sameView()) open(result.sessionId);
      }
    } else {
      latest();
      await write("send", { ...target, ...(await message({ sessionId: id })) }, submission);
    }
    settleEngineDraft(sessionStorage, key, submittedEdit, destination);
    sessionStorage.removeItem(key + ".provisional");
    if (sameView()) setPhoto(undefined);
    if (live.current) redraw();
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
          {info.engine==="codex" && <AccountQuota key={quotaKey} cacheKey={quotaKey} online={online} executionState={snap?.runId?"running":"idle"} statusText={snap?.runId?"正在执行":"就绪"} request={quotaRequest}/>}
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
            sessionStorage.removeItem(viewKey);
            setCreating(false);
          }}
        >
          会话列表
        </button>
      </header>
      {!online && <p role="status">正在重新连接电脑…</p>}
      {error && <p role="alert">{error}</p>}
      {recovery && !busy && (
        <div role="status">
          {listOpen ? "旧版本留下了一次待核对的操作。" : "本会话上次操作待核对。"}
          <button
            onClick={() =>
              void act(async () => {
                const r = await call<Operation>("operation.read", {
                  opId: recovery.opId,
                });
                if (!sameView()) return;
                if (r.status === "pending") {
                  setError("电脑仍在处理");
                  return;
                }
                if (r.status === "unknown") {
                  if (checkedUnknown !== recovery.opId) {
                    setCheckedUnknown(recovery.opId);
                    setError(
                      "未能从工具历史确认这次发送。请先查看会话记录，再决定是否解除等待。",
                    );
                    return;
                  }
                  await call("operation.resolve", {
                    opId: recovery.opId,
                    decision: "acknowledge",
                  });
                  if (sameView()) setError("已记录核对，请查看对话后决定是否再次发送。");
                }
                if (!clearPending(sessionStorage, recoveryKey, recovery.opId)) return;
                if (r.status === "accepted" && recovery.action === "send" && recovery.submittedEdit !== undefined) {
                  const destination = recovery.newSession && r.sessionId ? engineDraftKey(scope, info.instanceId, r.sessionId) : key;
                  settleEngineDraft(sessionStorage, key, recovery.submittedEdit, destination);
                  sessionStorage.removeItem(key + ".provisional");
                  if (sameView()) setPhoto(undefined);
                }
                if (r.status === "accepted" && recovery.action === "create" && (r.sessionId || r.draftId)) {
                  const project = recovery.cwd ?? cwd;
                  setCwd(project);
                  sessionStorage.setItem(key + ".provisional", JSON.stringify({ cwd: project, draftId: r.draftId, sessionId: r.sessionId }));
                }
                if (r.status === "accepted" && r.sessionId && recovery.action !== "create" && sameView()) open(r.sessionId);
                if (r.status === "failed" || r.status === "expired") setError(engineFailureText(r.failure || { code:r.code || (r.status === "expired" ? "operation_expired" : "engine_request_failed") }));
                redraw();
              })
            }
          >
            {checkedUnknown === recovery.opId
              ? "我已查看记录，解除等待"
              : "核对结果"}
          </button>
        </div>
      )}
      {info.reason && <p role="status">{info.reason}</p>}
      {listOpen ? (
        <div className="engine-list">
          <button
            disabled={!info.writable || !online}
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
              {rows.map(s => <button className="engine-session" key={s.id} onClick={() => open(s.id)}><span>{s.title}</span>
                {s.state && <small data-state={s.state}>{stateLabel[s.state]}</small>}</button>)}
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
          <div className="conversation-history engine-reader">
          <div className="engine-history" ref={history} onScroll={event => {
            const panel = event.currentTarget;
            if (!reading) return;
            if (viewport.onScroll(panel)) setBrowsing(!viewport.following);
            if (viewport.following) sessionStorage.removeItem(key + ".scroll");
            else sessionStorage.setItem(key + ".scroll", String(panel.scrollTop));
          }}>
            <div ref={historyContent}>
            {creating ? (
              <label>
                项目目录
                <input
                  value={cwd}
                  disabled={busy || !!unresolved}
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
                    if (history.current && viewport.following) viewport.pause(history.current);
                    setBrowsing(true);
                    const page = await call<Snapshot>("read", {
                      sessionId: id,
                      cursor: olderPage ? olderPage.cursor : snap.nextCursor,
                    });
                    if (sameView()) {
                      setEarlier((v) => [...page.items, ...v]);
                      setOlderPage({ cursor: page.nextCursor });
                    }
                  }, false)
                }
              >
                查看更早的消息
              </button>
            )}
            <ThreadReferenceContext.Provider value={{ sessions, childIds: new Set(snap?.subagents), open: async (threadId) => {
              await call("read", { sessionId: threadId, limit: 1 });
              if (live.current && currentId.current === id) open(threadId);
            } }}>
            {snap &&
              [
                ...new Map(
                  [...earlier, ...snap.items].map((m) => [m.id, m]),
                ).values(),
              ].filter(m => info.engine !== "codex" || m.role !== "user" || m.image || !hiddenInternalContext({ kind:"user", text:m.text })).map((m) => (
                <article key={m.id} data-role={m.role} data-timeline-id={m.notice ? undefined : m.id}>
                  {m.notice ? <TimelineNoticeMarker item={{ id:m.id, kind:"system", text:"", notice:m.notice }} />
                    : m.role === "assistant" ? <div className="markdown-body"><MessageMarkdown text={m.text}
                      threadReferences={info.engine === "codex"} streaming={Boolean(snap.runId)} /></div> : m.text}
                  {m.image && <EngineImage key={id + "/" + m.image} sessionId={id} itemId={m.image}
                    online={online} request={call} open={setViewing} />}
                </article>
              ))}
            </ThreadReferenceContext.Provider>
            {!!snap?.subagents?.length && (
              <details>
                <summary>子 Agent · {snap.subagents.length}</summary>
                {snap.subagents.map((s,i) => info.engine === "claude" ?
                  <ClaudeSubagent key={id+"/"+s} sessionId={id} agentId={s} index={i} request={call} online={online} openImage={setViewing}/>
                  : <button type="button" key={s} onClick={() => open(s)}>{snap.subagentTitles?.[s] || ("子会话 "+(i+1))}</button>)}
              </details>
            )}
            {viewing && (
              <ImageViewer
                key={viewing.key}
                images={[viewing]}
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
          </div>
          {browsing && reading && <JumpLatest key={key} items={snap.items} onLatest={latest} />}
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
                  accept="image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif"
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
              <EngineMessageInput key={key} draftKey={key} hasPhoto={!!photo}
                disabled={busy || !online || !info.writable || !!unresolved} />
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
