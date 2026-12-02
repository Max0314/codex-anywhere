import { useEffect, useRef, useState } from "react";
import { readEngineOriginal } from "./engine-original";
import type { ImageViewerEntry } from "./image-save-dialog";

type Payload = { name: string; mime: string; data: string };
type Request = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;

export function EngineImage({ sessionId, itemId, request, online, open }: {
  sessionId: string; itemId: string; request: Request; online: boolean; open: (image: ImageViewerEntry) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [thumbnail, setThumbnail] = useState("");
  const [error, setError] = useState("");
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
  function showPreview() {
    open({
      key: itemId, name: "对话图片", preview: thumbnail,
      readPreview: async () => {
        const image = await request<Payload>("image.read", { sessionId, itemId, thumbnail: true });
        return "data:" + image.mime + ";base64," + image.data;
      },
      readOriginal: (signal, onProgress) =>
        readEngineOriginal(request, sessionId, itemId, () => !signal.aborted, onProgress),
    });
  }
  return <div className="engine-attachment">
    <button ref={button} type="button" disabled={!online} aria-label="查看图片" onClick={showPreview}>
      {thumbnail ? <img src={thumbnail} alt="对话图片" /> : "查看图片"}
    </button>
    {error && <small role="status">{error}</small>}
  </div>;
}
