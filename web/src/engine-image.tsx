import { useEffect, useRef, useState } from "react";

type Payload = { name: string; mime: string; data: string };
type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;

export function EngineImage({ sessionId, itemId, request, online, open }: {
  sessionId: string; itemId: string; request: Request; online: boolean; open: (file: File) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const live = useRef(false);
  const [thumbnail, setThumbnail] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    if (!online || !button.current || thumbnail) return;
    let cancelled = false;
    function load() {
      void request<Payload>("image.read", { sessionId, itemId, thumbnail: true }).then(image => {
        if (!cancelled) { setError(""); setThumbnail("data:" + image.mime + ";base64," + image.data); }
      }).catch(() => {
        if (!cancelled) setError("缩略图暂不可用");
      });
    }
    const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { observer?.disconnect(); load(); }
    }, { rootMargin: "180px" });
    if (observer) observer.observe(button.current); else load();
    return () => { cancelled = true; observer?.disconnect(); };
  }, [request, sessionId, itemId, online, thumbnail]);
  async function showOriginal() {
    setLoading(true); setError("");
    try {
      const image = await request<Payload>("image.read", { sessionId, itemId });
      const bytes = Uint8Array.from(atob(image.data), c => c.charCodeAt(0));
      if (live.current) open(new File([bytes], image.name, { type: image.mime }));
    } catch {
      if (live.current) setError("原图暂不可用，请检查电脑上的文件。");
    } finally {
      if (live.current) setLoading(false);
    }
  }
  return <div className="engine-attachment">
    <button ref={button} type="button" disabled={!online || loading} aria-label="打开原图" onClick={() => void showOriginal()}>
      {thumbnail ? <img src={thumbnail} alt="对话图片" /> : "查看图片"}
    </button>
    {(loading || error) && <small role="status">{loading ? "正在读取原图…" : error}</small>}
  </div>;
}
