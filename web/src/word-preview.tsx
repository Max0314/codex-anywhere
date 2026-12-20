import { useEffect, useState } from 'react';
import { t } from './i18n';
import { readWord } from './word-document';

export function WordPreview({file}: {file: File}) {
  const [preview,setPreview] = useState<ReturnType<typeof readWord> | null>();
  useEffect(() => {
    let closed = false;
    void file.arrayBuffer().then(buffer => {
      if (!closed) setPreview(readWord(new Uint8Array(buffer)));
    }).catch(() => { if (!closed) setPreview(null); });
    return () => { closed = true; };
  }, [file]);
  if (!preview) return <div className="markdown-preview-state">{preview === null
    ? t('无法提取正文，请保存原文件后用 Word 打开。','Cannot read this document. Save the original to open it in Word.')
    : t('正在打开 Word 文档…','Opening Word document…')}</div>;
  return <article className="word-preview">
    <small>{t('正文与表格预览 · 完整排版和图片请查看原文件','Text and tables only · Save the original for layout and images')}</small>
    {preview.blocks.map((block,i) => 'rows' in block
      ? <div className="markdown-table-scroll" key={i}><table><tbody>
          {block.rows.map((row,j) => <tr key={j}>{row.map((cell,k) => <td key={k}>{cell}</td>)}</tr>)}
        </tbody></table></div>
      : block.heading ? <h3 key={i}>{block.text}</h3> : <p key={i}>{block.text}</p>)}
    {preview.truncated && <small>{t('仅显示部分内容，请保存原文查看全文。','Partial preview. Save the original to read more.')}</small>}
  </article>;
}
