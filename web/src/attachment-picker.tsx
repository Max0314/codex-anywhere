import { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { BridgeRequest } from './bridge-request-manager';
import { MAX_ATTACHMENTS, type ConversationFile, type DraftAttachment } from './attachment-draft';
import { historyItems, type TimelineItem } from './history-utils';
import type { Session, HistoryPage } from './app-types';
import { conversationFiles, asReference } from './conversation-files';
import { t } from './i18n';
import { MediaIcon } from './media-icon';
import { attachmentFileType, mediaType } from './file-utils';
import { FilePreviewWindow } from './file-preview-window';

function fileIcon(path: string) {
  if (/\.(png|webp|jpe?g|gif|avif|heic|bmp)$/i.test(path)) return 'image';
  const type = mediaType(path);
  return type?.startsWith('video') ? 'video' : type?.startsWith('audio') ? 'audio' : 'file';
}

export function AttachmentPicker({
  session,
  sessions,
  timeline,
  images = [],
  urls,
  request,
  items,
  add,
  cite,
  close,
  cwd,
  canBrowse,
  older,
}: {
  session: string | null;
  sessions: Session[];
  timeline: TimelineItem[];
  images?: Array<{ path: string }>;
  urls: Record<string, string>;
  request: BridgeRequest;
  items: DraftAttachment[];
  add: (files: File[]) => void;
  cite: (files: ConversationFile[]) => void;
  close: () => void;
  cwd?: string;
  canBrowse?: boolean;
  older?: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState(session || '');
  const [tab, setTab] = useState<'history' | 'pc'>('history');
  const [folder, setFolder] = useState(cwd || '');
  const [dirs, setDirs] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const [files, setFiles] = useState<ConversationFile[]>([]);
  const [preview, setPreview] = useState<ConversationFile>();
  const [selected, setSelected] = useState<ConversationFile[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [attempt, retry] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [folder, tab, target, search, filter]);
  const available = MAX_ATTACHMENTS - items.length;
  const initial = useRef({ timeline, older, images });
  useEffect(() => {
    dialog.current?.showModal?.();
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const options = { signal: abort.signal };
    setLoading(true);
    setError('');
    setMore(null);
    if (!cursor) {
      setFiles([]);
      setDirs([]);
    }
    (async () => {
      if (tab === 'pc') {
        if (!folder || !canBrowse) return;
        const page = await request<{ folders: string[]; files: string[]; nextCursor: string | null }>(
          'file.browse',
          { path: folder, cursor, threadId: session },
          options,
        );
        if (abort.signal.aborted) return;
        setDirs((old) => [...(cursor ? old : []), ...page.folders]);
        setFiles((old) => [...(cursor ? old : []), ...page.files.flatMap((path) => asReference(path) || [])]);
        setMore(page.nextCursor);
        return;
      }
      if (!target) return;
      if (target === session && !cursor) {
        const found = conversationFiles(initial.current.timeline);
        for (const image of initial.current.images) {
          const file = asReference(image.path);
          if (file && !found.some((f) => f.path === file.path)) found.push(file);
        }
        setFiles(found);
        setMore(initial.current.older || null);
        return;
      }
      const page = await request<HistoryPage>(
        'session.turns.list',
        { threadId: target, mode: 'conversation', cursor, limit: 20 },
        options,
      );
      if (abort.signal.aborted) return;
      if (page.threadId !== target) throw Error('wrong_session');
      const batch = conversationFiles(historyItems(page.turns, page.source));
      setFiles((old) => [
        ...new Map([...(cursor ? old : []), ...batch].map((file) => [file.path, file])).values(),
      ]);
      setMore(page.nextCursor);
    })()
      .catch(() => {
        if (!abort.signal.aborted)
          setError(t('暂时无法读取，请重试或切换来源。', 'Unable to load. Retry or choose another source.'));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [tab, folder, target, session, cursor, request, canBrowse, attempt]);
  const folders = dirs.filter((d) => d.toLowerCase().includes(search.trim().toLowerCase()));
  const shown = useMemo(
    () =>
      files.filter((f) => {
        const icon = fileIcon(f.path);
        const kind = icon === 'video' || icon === 'audio' ? 'media' : icon;
        return (!filter || filter === kind) && f.path.toLowerCase().includes(search.trim().toLowerCase());
      }),
    [files, filter, search],
  );
  function upload(input: HTMLInputElement) {
    if (input.files?.length) {
      if (selected.length) cite(selected);
      add(Array.from(input.files));
      close();
    }
    input.value = '';
  }
  function navigate(path: string) {
    setFolder(path);
    setCursor(null);
    setSearch('');
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="mobile-sheet file-picker"
      onCancel={close}
      aria-label={t('添加附件', 'Add attachments')}
    >
      <header>
        <button type="button" aria-label={t('取消', 'Cancel')} onClick={close}>
          <MediaIcon kind="close" />
        </button>
        <strong>{t('添加附件', 'Add attachments')}</strong>
        <button
          type="button"
          className="primary"
          disabled={!selected.length}
          onClick={() => {
            cite(selected);
            close();
          }}
        >
          {t('引用', 'Add')}
          {selected.length ? ' · ' + selected.length : ''}
        </button>
      </header>
      <div className="upload-sources">
        {[
          [t('拍照', 'Camera'), 'image/*', 'environment'],
          [t('相册', 'Photos'), 'image/*,video/*', undefined],
          [t('手机文件', 'Files'), undefined, undefined],
        ].map(([title, accept, capture], i) => (
          <label key={title}>
            <MediaIcon kind={i === 0 ? 'camera' : i === 1 ? 'image' : 'folder'} />
            {title}
            <input
              type="file"
              accept={accept}
              capture={capture ? 'environment' : undefined}
              multiple={!capture}
              onChange={(e) => upload(e.currentTarget)}
            />
          </label>
        ))}
      </div>
      <div className="picker-source">
        <label className="picker-location">
          <MediaIcon kind={tab === 'pc' ? 'folder' : 'cite'} />
          <select
            aria-label={t('引用来源', 'Reference source')}
            value={tab === 'pc' ? '@pc' : target}
            onChange={(e) => {
              const value = e.target.value;
              setCursor(null);
              setSearch('');
              setFilter('');
              if (value === '@pc') setTab('pc');
              else {
                setTarget(value);
                setTab('history');
              }
            }}
          >
            <option value={session || ''}>{t('当前对话', 'This conversation')}</option>
            {canBrowse && cwd && <option value="@pc">{t('电脑项目文件', 'Project files on computer')}</option>}
            {sessions
              .filter((s) => s.id !== session)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.preview || s.id}
                </option>
              ))}
          </select>
        </label>
        {tab === 'pc' && (
          <button
            type="button"
            onClick={() =>
              navigate(folder.slice(0, Math.max(cwd!.length, folder.lastIndexOf('\\'), folder.lastIndexOf('/'))))
            }
            disabled={folder === cwd}
          >
            <MediaIcon kind="up" /> {folder}
          </button>
        )}
        <label className="picker-search">
          <MediaIcon kind="search" />
          <input
            aria-label={t('搜索文件名或路径', 'Find by name or path')}
            placeholder={t('搜索文件名或路径', 'Find by name or path')}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <nav>
          {[
            ['', t('全部', 'All')],
            ['image', t('图片', 'Images')],
            ['file', t('文件', 'Files')],
            ['media', t('音视频', 'Media')],
          ].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={k === filter} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </nav>
      </div>
      {tab === 'history' && session && canBrowse && cwd && <button type="button" className="picker-project"
        onClick={() => { setCursor(null); setFilter(''); setSearch(''); setTab('pc'); }}>
        <MediaIcon kind="folder" />{t('浏览电脑项目文件','Browse project files')} ›
      </button>}
      <div className="picker-files" ref={results} aria-busy={loading}>
        {folders.map((d) => (
          <button type="button" key={d} onClick={() => navigate(d)}>
            <b>
              <MediaIcon kind="folder" />
            </b>
            <span>{d.split(/[\\/]/).pop()}</span>›
          </button>
        ))}
        {shown.map((f) => {
          const used = items.some((item) => item.reference && item.file.path === f.path);
          const chosen = selected.some((x) => x.path === f.path);
          return (
            <div className="picker-entry" key={f.path}>
              <button
                type="button"
                aria-pressed={used || chosen}
                disabled={used || (!chosen && selected.length >= available)}
                title={f.path}
                onClick={() => setSelected((old) => (chosen ? old.filter((x) => x.path !== f.path) : [...old, f]))}
              >
                {urls[f.path] ? (
                  <img alt="" src={urls[f.path]} loading="lazy" />
                ) : (
                  <b data-kind={fileIcon(f.path)}>
                    <MediaIcon kind={fileIcon(f.path)} />
                  </b>
                )}
                <span>
                  {f.name}
                  <small dir="auto">
                    {used
                      ? t('已在输入框中', 'Already attached')
                      : f.path.slice(0, -f.name.length).replace(/[\\/]$/, '') || '/'}
                  </small>
                </span>
                <i>{used || chosen ? <MediaIcon kind="check" /> : null}</i>
              </button>
              <button type="button" className="picker-open" aria-label={t('查看文件 ','View file ')+f.name}
                onClick={() => setPreview(f)}>{t('查看','View')}</button>
            </div>
          );
        })}
        {error && (
          <div role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => retry((n) => n + 1)}>
              {t('重试', 'Retry')}
            </button>
          </div>
        )}
        {loading ? (
          <p>{t('正在读取…', 'Loading…')}</p>
        ) : (
          !error && !shown.length && !folders.length && <p>{t('没有匹配的文件', 'No matching files')}</p>
        )}
        {more && (
          <button type="button" onClick={() => setCursor(more)}>
            {t('加载更多', 'Load more')}
          </button>
        )}
      </div>
      {preview && <FilePreviewWindow key={preview.path} path={preview.path} name={preview.name}
        kind={attachmentFileType(preview.path)?.kind || 'file'} fileType={attachmentFileType(preview.path)?.label}
        onClose={() => setPreview(undefined)} />}
      {!!selected.length && (
        <div className="picked-files" aria-label={t('已选择', 'Selected')}>
          {selected.map((f) => (
            <button
              key={f.path}
              type="button"
              title={f.path}
              aria-label={t('移除 ', 'Remove ') + f.name}
              onClick={() => setSelected((old) => old.filter((x) => x.path !== f.path))}
            >
              {urls[f.path] ? <img alt="" src={urls[f.path]} /> : <MediaIcon kind={fileIcon(f.path)} />}
              <span>{f.name}</span>
              <MediaIcon kind="close" />
            </button>
          ))}
        </div>
      )}
      <small aria-live="polite">
        <span>
          {selected.length >= available
            ? t('已达附件上限', 'Attachment limit reached')
            : t('引用电脑原文件，无需上传', 'Originals stay on your computer')}
        </span>
        <span>
          {items.length + selected.length} / {MAX_ATTACHMENTS}
        </span>
      </small>
    </dialog>,
    document.body,
  );
}
