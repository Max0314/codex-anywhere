import { useEffect, useRef, useState } from 'react';
import { openPresentation, type Presentation, type Slide, type SlideItem } from './presentation-document';
import { t } from './i18n';
import { MediaIcon } from './media-icon';
import './presentation-preview.css';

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

function Paper({ deck, slide, zoom }: { deck: Presentation; slide: Slide; zoom: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  useEffect(() => {
    const node = frame.current!;
    const resize = () => setFit(Math.max(0, Math.min((node.clientWidth-24)/deck.width, (node.clientHeight-20)/deck.height)));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [deck]);
  useEffect(() => { frame.current!.scrollLeft = frame.current!.scrollTop = 0; }, [zoom]);
  const scale = fit * zoom;
  return <div className="deck-frame" ref={frame}>
    <div className="deck-paper" style={{width:deck.width*scale, height:deck.height*scale}}>
      <div className="deck-surface" style={{width:deck.width, height:deck.height, backgroundColor:slide.background,
        transform:'scale(' + scale + ')'}}>
        {slide.items.map((item,i) => <Item key={i} item={item} slide={slide} />)}
      </div>
    </div>
  </div>;
}

export default function PresentationPreview({ file }: { file: File }) {
  const [deck, setDeck] = useState<Presentation>();
  const [slide, setSlide] = useState<Slide | null>();
  const [index, setIndex] = useState(0);
  const [message, setMessage] = useState('');
  const [zoom, setZoom] = useState(1);
  const [reading, setReading] = useState(false);
  const touch = useRef<{x:number; y:number} | null>(null);
  useEffect(() => {
    let closed = false;
    void file.arrayBuffer().then(buffer => {
      if (!closed) setDeck(openPresentation(new Uint8Array(buffer), file.name));
    }).catch(error => {
      if (closed) return;
      setMessage(error instanceof Error && error.message === 'presentation_locked'
        ? t('演示文稿受密码保护，请保存原文件后打开。','Password-protected presentation. Save the original to open it.')
        : t('无法预览这份演示文稿，请保存原文件后打开。','Cannot preview this presentation. Save the original to open it.'));
    });
    return () => { closed = true; };
  }, [file]);
  useEffect(() => {
    if (!deck) return;
    const timer = setTimeout(() => {
      try { setSlide(deck.page(index)); }
      catch { setSlide(null); }
    }, 0);
    return () => clearTimeout(timer);
  }, [deck, index]);

  if (!deck) return <div className="markdown-preview-state" role="status">
    {message || t('正在打开演示文稿…','Opening presentation…')}
  </div>;
  const jump = (page: number) => {
    if (page < 0 || page >= deck.count || page === index) return;
    setZoom(1);
    setSlide(undefined);
    setIndex(page);
  };
  const display = !!slide?.items.length && !deck.textOnly;
  const textOnly = !display || reading;
  return <section className="deck-viewer" onKeyDown={event => {
    if (event.target instanceof HTMLSelectElement || zoom > 1) return;
    if (event.key === 'ArrowLeft') jump(index - 1);
    if (event.key === 'ArrowRight') jump(index + 1);
  }}>
    <div className="deck-body" onTouchStart={event => {
      const point = event.touches[0];
      touch.current = zoom === 1 && event.touches.length === 1 ? {x:point.clientX, y:point.clientY} : null;
    }} onTouchCancel={() => { touch.current = null; }} onTouchEnd={event => {
      const start = touch.current;
      touch.current = null;
      if (!start || event.touches.length || !window.getSelection()?.isCollapsed) return;
      const point = event.changedTouches[0];
      const dx = point.clientX - start.x, dy = point.clientY - start.y;
      if (Math.abs(dx) > Math.max(50, Math.abs(dy)*1.5)) jump(index + (dx < 0 ? 1 : -1));
    }}>
      {!slide ? <div role="status" className="markdown-preview-state">{slide === null ?
        t('本页无法显示，可以继续翻页或保存原文件。','Page unavailable. Try another slide or save the original.') :
        t('正在载入…','Loading…')}</div> : <>
        {!textOnly && <Paper deck={deck} slide={slide} zoom={zoom} />}
        {zoom === 1 && (textOnly || slide.text.length > 0) &&
          <article key={index} className={'deck-text' + (textOnly ? ' expanded' : '')}>
            <small>{t('本页文字','Slide text')}</small>
            {slide.text.length ? slide.text.map((line, i) => <p key={i}>{line}</p>) :
              <p>{t('本页没有可提取的文字，请查看原文件。','No readable text. See the original.')}</p>}
          </article>}
        {slide.partial && <small className="deck-hint">{deck.textOnly ?
          t('文字预览 · 图片和排版请查看原文件','Text only · See the original for images and layout') :
          t('部分内容需在原文件中查看','Some elements require the original file')}</small>}
      </>}
    </div>
    <nav aria-label={t('幻灯片','Slides')}>
      <button type="button" disabled={!index} aria-label={t('上一页','Previous slide')} onClick={() => jump(index-1)}>
        <MediaIcon kind="chevron" />
      </button>
      <label><span aria-live="polite">{index + 1} / {deck.count}</span>
        <select aria-label={t('跳转到','Go to slide')} value={index} onChange={e => jump(Number(e.target.value))}>
          {Array.from({length:deck.count}, (_,i) => <option value={i} key={i}>{i + 1}</option>)}
        </select>
      </label>
      <button type="button" disabled={index+1 === deck.count} aria-label={t('下一页','Next slide')} onClick={() => jump(index+1)}>
        <MediaIcon kind="chevron" />
      </button>
      {!deck.textOnly && <div className="deck-actions">
        <button type="button" disabled={!display || reading} aria-label={zoom === 1 ? t('放大','Zoom in') : t('适合屏幕','Fit slide')}
          onClick={() => setZoom(zoom === 1 ? 2 : 1)}><MediaIcon kind={zoom === 1 ? 'expand' : 'shrink'} /></button>
        <button type="button" aria-pressed={reading} disabled={!display} onClick={() => {
          setZoom(1); setReading(value => !value);
        }}>{reading ? t('版式','Slide') : t('文字','Text')}</button>
      </div>}
    </nav>
  </section>;
}
