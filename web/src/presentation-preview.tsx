import { useEffect, useMemo, useRef, useState } from 'react';
import { openPresentation, type Presentation } from './presentation-document';
import { Filmstrip, SlideStage, type StageHandle } from './presentation-stage';
import { swipeStep, type Point } from './presentation-gestures';
import { t } from './i18n';
import { MediaIcon } from './media-icon';
import './presentation-preview.css';

type Focus = { focus: boolean; setFocus: (focus: boolean) => void };

export default function PresentationPreview({ file, ...focus }: { file: File } & Focus) {
  const [deck, setDeck] = useState<Presentation>();
  const [message, setMessage] = useState('');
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

  return deck ? <Viewer deck={deck} {...focus} /> : <div className="markdown-preview-state" role="status">
    {message || t('正在打开演示文稿…','Opening presentation…')}
  </div>;
}

function Viewer({ deck, focus, setFocus }: { deck: Presentation } & Focus) {
  const [index, setIndex] = useState(0);
  const [reading, setReading] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const viewer = useRef<HTMLElement>(null);
  const stage = useRef<StageHandle>(null);
  const touch = useRef<Point | null>(null);
  const slide = useMemo(() => {
    try { return deck.page(index); }
    catch { return null; }
  }, [deck,index]);
  const pageOptions = useMemo(() => Array.from({length:deck.count}, (_,i) =>
    <option value={i} key={i}>{i + 1}</option>), [deck]);

  const display = !!slide?.items.length && !deck.textOnly;
  const textOnly = !display || reading;
  const jump = (page: number) => {
    if (page < 0 || page >= deck.count || page === index) return;
    setZoomed(false);
    setIndex(page);
  };
  useEffect(() => {
    // The file dialog initially holds focus, including before the first click.
    const dialog = viewer.current?.closest('dialog');
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLSelectElement || event.altKey || event.ctrlKey || event.metaKey || zoomed) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        jump(index + (event.key === 'ArrowRight' ? 1 : -1));
      }
    }
    dialog?.addEventListener('keydown', onKey);
    return () => dialog?.removeEventListener('keydown', onKey);
  }, [index,zoomed,deck]);

  const mode = reading ? t('版式','Slide') : t('文字','Text');
  const expand = focus ? t('退出沉浸','Exit focus') : t('沉浸查看','Focus view');
  const zoom = zoomed ? t('适合屏幕','Fit slide') : t('放大','Zoom in');
  return <section className="deck-viewer" ref={viewer} data-focus={focus || undefined}>
    <div className="deck-body" data-reading={textOnly || undefined} data-split={!!slide?.text.length && !focus || undefined}>
      {!slide ? <div role="status" className="markdown-preview-state">
        {t('本页无法显示，可以继续翻页或保存原文件。','Page unavailable. Try another slide or save the original.')}
      </div> : <>
        {!textOnly && <SlideStage key={index} deck={deck} slide={slide} ref={stage}
          onZoom={setZoomed} onStep={step => jump(index+step)} />}
        {(textOnly || (!focus && slide.text.length > 0)) &&
          <article key={'text-' + index} className={'deck-text' + (textOnly ? ' expanded' : '')}
            onTouchStart={e => {
              const p = e.touches[0];
              touch.current = e.touches.length === 1 ? { x:p.clientX,y:p.clientY } : null;
            }}
            onTouchCancel={() => { touch.current = null; }}
            onTouchEnd={e => {
              const start = touch.current;
              touch.current = null;
              if (!start || e.touches.length || !window.getSelection()?.isCollapsed) return;
              const p = e.changedTouches[0];
              jump(index + swipeStep(p.clientX-start.x,p.clientY-start.y,e.currentTarget.clientWidth));
            }}>
            <small>{deck.textOnly ? t('文字预览','Text preview') : t('本页文字','Slide text')}</small>
            {slide.text.length ? slide.text.map((line, i) => <p key={i}>{line}</p>) :
              <p>{t('本页没有可提取的文字，请查看原文件。','No readable text. See the original.')}</p>}
          </article>}
      </>}
      {!focus && !reading && !deck.textOnly && deck.count > 1 &&
        <Filmstrip deck={deck} index={index} slide={slide} jump={jump} />}
      {slide?.partial && !focus && <small className="deck-hint">{deck.textOnly ?
        t('图片和排版请查看原文件','See the original for images and layout') :
        t('部分内容需在原文件中查看','Some elements require the original file')}</small>}
    </div>
    <nav aria-label={t('幻灯片','Slides')}>
      {!deck.textOnly && !focus && <button className="deck-mode" type="button" aria-pressed={reading}
        disabled={!display && !reading} onClick={() => { setZoomed(false); setReading(!reading); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{reading ?
          <path d="M3 5h18v14H3ZM6 9h12M6 13h7"/> : <path d="M3 7V5h12v2M9 5v14m-3 0h6m1-7v-1h8v1m-4-1v8m-2 0h4"/>}</svg>
        <span>{mode}</span>
      </button>}
      <div className="deck-pager">
        <button type="button" disabled={!index} aria-label={t('上一页','Previous slide')} onClick={() => jump(index-1)}>
          <MediaIcon kind="chevron" />
        </button>
        <label data-long={deck.count >= 1000 || undefined}>
          <span aria-live="polite" aria-atomic="true">{index+1}<span>{deck.count >= 1000 ? '/' : ' / '}{deck.count}</span></span>
          {deck.count > 1 && <><MediaIcon kind="chevron" />
            <select aria-label={t('跳转到','Go to slide')} value={index} onChange={e => {
              jump(Number(e.target.value)); e.target.blur();
            }}>{pageOptions}</select></>}
        </label>
        <button type="button" disabled={index+1 === deck.count} aria-label={t('下一页','Next slide')} onClick={() => jump(index+1)}>
          <MediaIcon kind="chevron" />
        </button>
      </div>
      {!deck.textOnly && !reading && <div className="deck-actions">
        <button type="button" disabled={!display} aria-label={zoom} title={zoom} onClick={() => stage.current?.toggleZoom()}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10" cy="10" r="7"/><path d="m15.5 15.5 5 5M7 10h6"/>{!zoomed && <path d="M10 7v6"/>}
          </svg>
        </button>
        <button type="button" aria-label={expand} title={expand} aria-pressed={focus}
          disabled={!display && !focus} onClick={() => setFocus(!focus)}>
          <MediaIcon kind={focus ? 'shrink' : 'expand'} />
        </button>
      </div>}
    </nav>
  </section>;
}
