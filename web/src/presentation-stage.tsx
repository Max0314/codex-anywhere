import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type Ref } from 'react';
import type { Presentation, Slide, SlideItem } from './presentation-document';
import { fitted, slideView, swipeStep, tileWidth, visiblePages, type Point, type View } from './presentation-gestures';
import { t } from './i18n';

function Picture({ image }: { image: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const local = URL.createObjectURL(image);
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [image]);
  return url ? <img src={url} alt="" decoding="async" draggable={false} /> : null;
}

function Item({ item, slide }: { item: SlideItem; slide: Slide }) {
  const image = item.image && slide.images.get(item.image);
  const table = item.rows;
  return <div className="deck-item" style={{
    left:item.x, top:item.y, width:item.w, height:item.h,
    backgroundColor:item.fill, border: item.line ? '1px solid ' + item.line : undefined,
    borderRadius: item.kind === 'ellipse' ? '50%' : item.kind === 'roundRect' ? 12 : 0,
    transform:item.angle ? 'rotate(' + item.angle + 'deg)' : undefined,
  }}>
    {image && <Picture image={image} />}
    {table && <table style={{fontSize:Math.min(18, Math.max(7, item.h / table.length * .55))}}>
      <tbody>{table.map((row,i) => <tr key={i}>
        {row.map((cell,j) => <td key={j}>{cell}</td>)}
      </tr>)}</tbody>
    </table>}
    {!!item.paragraphs?.length && <div className="deck-copy" style={{
      padding:item.padding, justifyContent:item.anchor === 'ctr' ? 'center' : item.anchor === 'b' ? 'flex-end' : 'flex-start',
    }}>
      {item.paragraphs.map((p,i) => <div key={i} style={{textAlign:p.align}}>
        {p.runs.map((run,j) => <span key={j} style={{fontSize:run.font,color:run.color,
          fontWeight:run.bold ? 700 : 400,fontStyle:run.italic ? 'italic' : 'normal'}}>{run.text}</span>)}
      </div>)}
    </div>}
  </div>;
}

const Surface = memo(function Surface({ deck, slide, scale }: { deck: Presentation; slide: Slide; scale: number }) {
  return <div className="deck-surface" style={{width:deck.width, height:deck.height, backgroundColor:slide.background,
    transform:'scale(' + scale + ')'}}>
    {slide.items.map((item,i) => <Item key={i} item={item} slide={slide} />)}
  </div>;
});

export type StageHandle = { toggleZoom: () => void };

export function SlideStage({ deck, slide, onStep, onZoom, ref }: {
  deck: Presentation; slide: Slide; onStep: (step: number) => void; onZoom: (zoomed: boolean) => void;
  ref: Ref<StageHandle>;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState(fitted);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: Point; distance: number; view: View; single: boolean } | null>(null);
  const lastTap = useRef<(Point & { time: number }) | null>(null);
  const scale = Math.min(size.width / deck.width, size.height / deck.height);
  const paper = { width:deck.width * scale, height:deck.height * scale };
  useLayoutEffect(() => {
    const node = frame.current!;
    function resize() {
      pointers.current.clear();
      gesture.current = lastTap.current = null;
      setSize({ width:node.clientWidth, height:node.clientHeight });
      setView(fitted);
      onZoom(false);
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [onZoom]);
  function place(next: View) {
    setView(next);
    if ((view.zoom > 1) !== (next.zoom > 1)) onZoom(next.zoom > 1);
  }
  function toggleZoom(at = { x:0, y:0 }) {
    place(view.zoom > 1 ? fitted : slideView(view, at, at, 2, paper, size));
  }
  useImperativeHandle(ref, () => ({ toggleZoom }));
  function point(e: PointerEvent) {
    const box = frame.current!.getBoundingClientRect();
    return { x:e.clientX - box.left - box.width / 2, y:e.clientY - box.top - box.height / 2 };
  }
  function centre() {
    const [a,b] = pointers.current.values();
    return b ? { at:{x:(a.x+b.x)/2, y:(a.y+b.y)/2}, distance:Math.hypot(a.x-b.x,a.y-b.y) }
      : { at:a!, distance:0 };
  }
  function start(single: boolean) {
    const { at, distance } = centre();
    gesture.current = { start:at, distance, view, single };
    if (!single) lastTap.current = null;
  }
  function end(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size) return start(false);
    const g = gesture.current;
    gesture.current = null;
    if (cancelled || !g?.single) { lastTap.current = null; return; }
    const at = point(e);
    const dx = at.x - g.start.x, dy = at.y - g.start.y;
    if (Math.hypot(dx,dy) < 9) {
      const last = lastTap.current;
      if (last && e.timeStamp - last.time < 325 && Math.hypot(at.x - last.x, at.y - last.y) < 32) {
        toggleZoom(at);
        lastTap.current = null;
      } else lastTap.current = { ...at, time:e.timeStamp };
      return;
    }
    lastTap.current = null;
    const step = swipeStep(dx,dy,size.width);
    if (step && g.view.zoom === 1) onStep(step);
  }
  return <div className="deck-frame" ref={frame} data-zoomed={view.zoom > 1 || undefined}
    style={{'--deck-ratio':deck.width/deck.height} as CSSProperties}
    onPointerDown={e => {
      if (e.button !== 0 || pointers.current.size >= 2) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pointers.current.set(e.pointerId,point(e));
      start(pointers.current.size === 1);
    }}
    onPointerMove={e => {
      const g = gesture.current;
      if (!g || !pointers.current.has(e.pointerId)) return;
      pointers.current.set(e.pointerId,point(e));
      if (g.single && g.view.zoom === 1) return;
      const { at, distance } = centre();
      place(slideView(g.view,g.start,at,g.distance ? distance/g.distance : 1,paper,size));
    }}
    onPointerCancel={e => end(e,true)} onLostPointerCapture={e => end(e,true)}
    onPointerUp={e => end(e)}>
    <div className="deck-paper" style={{ ...paper,
      transform:'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')' }}>
      <Surface deck={deck} slide={slide} scale={scale} />
    </div>
  </div>;
}

// Delay off-page work until the rail stops moving. Never preload an entire deck.
function Thumbnail({ deck, index, selected }: { deck: Presentation; index: number; selected?: Slide }) {
  const [preview,setPreview] = useState<Slide>();
  useEffect(() => {
    if (selected) return;
    const timer = setTimeout(() => {
      try { setPreview(deck.page(index, true)); }
      catch { /* Keep the page number as a usable jump target. */ }
    }, 140 + (index % 12) * 16);
    return () => clearTimeout(timer);
  },[deck,index,selected]);
  const page = selected || preview;
  const scale = Math.min(82/deck.width,48/deck.height);
  return <div className="deck-tile" aria-hidden="true" style={{width:deck.width*scale,height:deck.height*scale}}>
    {page?.items.length ? <Surface deck={deck} slide={page} scale={scale} /> : index+1}
  </div>;
}

export function Filmstrip({ deck, index, slide, jump }: {
  deck: Presentation; index: number; slide: Slide | null; jump: (page: number) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [pages,setPages] = useState<number[]>([]);
  function update(node: HTMLDivElement) {
    const next = visiblePages(node.scrollLeft,node.clientWidth,deck.count);
    setPages(prev => prev[0] === next[0] && prev.length === next.length ? prev : next);
  }
  useLayoutEffect(() => {
    const node = rail.current!;
    function align() {
      if (node.clientWidth) {
        const left = index * tileWidth;
        if (left < node.scrollLeft || left + tileWidth > node.scrollLeft + node.clientWidth)
          node.scrollLeft = left - (node.clientWidth - tileWidth) / 2;
      }
      update(node);
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(node);
    return () => observer.disconnect();
  },[index,deck]);
  return <div ref={rail} className="deck-rail" role="group" aria-label={t('幻灯片缩略图','Slide thumbnails')}
    onScroll={e => update(e.currentTarget)}>
    <div style={{width:deck.count * tileWidth}}>
      {pages.map(i => <button type="button" key={i} style={{left:i*tileWidth,width:tileWidth}}
        aria-current={i === index ? 'page' : undefined} aria-label={t('第 ' + (i+1) + ' 页','Slide ' + (i+1))}
        onClick={() => jump(i)}>
        <Thumbnail index={i} deck={deck} selected={i === index && slide ? slide : undefined} />
        <span aria-hidden="true">{i+1}</span>
      </button>)}
    </div>
  </div>;
}
