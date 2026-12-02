import { useState } from 'react';
import { t } from './i18n';

export type SpreadsheetSheet = { name: string; cells: string[][]; truncated: boolean };
const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;
const WORKSHEET = /^xl\/worksheets\/[^/]+\.xml$/i;

export async function parseSpreadsheet(file: Uint8Array): Promise<SpreadsheetSheet[]> {
  const [{ unzipSync, strFromU8 }, { default: readWorkbook }] = await Promise.all([
    import('fflate'), import('read-excel-file/browser'),
  ]);
  let expandedBytes = 0;
  let entries = 0;
  const worksheets = unzipSync(file, { filter: entry => {
    expandedBytes += entry.originalSize;
    if (++entries > 1024 || expandedBytes > MAX_EXPANDED_BYTES) throw new Error('spreadsheet_too_large');
    return WORKSHEET.test(entry.name);
  } });
  // Sparse cells can imply a much larger grid than the ZIP's byte count.
  let cells = 0;
  for (const bytes of Object.values(worksheets)) {
    const sheet = new DOMParser().parseFromString(strFromU8(bytes), 'application/xml');
    let width = 0, height = 0;
    for (const cell of sheet.getElementsByTagNameNS('*', 'c')) {
      const address = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(cell.getAttribute('r') || '');
      if (!address) throw new Error('spreadsheet_invalid');
      const column = Array.from(address[1]).reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
      width = Math.max(width, column);
      height = Math.max(height, Number(address[2]));
    }
    cells += width * height;
    if (cells > 600_000) throw new Error('spreadsheet_too_large');
  }
  const workbook = await readWorkbook(file);
  if (!workbook.length) throw new Error('spreadsheet_invalid');
  return workbook.map(({ sheet, data }) => ({
    name: sheet,
    cells: data.slice(0, 100).map(row => row.slice(0, 30).map(value => value instanceof Date
      ? value.toLocaleString()
      : value === null ? '' : String(value))),
    truncated: data.length > 100 || data.some(row => row.length > 30),
  }));
}

export function SpreadsheetPreview({ sheets }: { sheets: SpreadsheetSheet[] }) {
  const [index, select] = useState(0);
  const sheet = sheets[index] || sheets[0];
  return <div className="workbook-preview">
    <label>{t('工作表', 'Worksheet')} <select value={index} onChange={event => select(Number(event.target.value))}>
      {sheets.map(({ name }, i) => <option key={i} value={i}>{name}</option>)}
    </select></label>
    {sheet.truncated && <p>{t('仅显示前 100 行、30 列。下载可查看完整表格。', 'Showing the first 100 rows and 30 columns. Download for the full worksheet.')}</p>}
    {sheet.cells.length ? <div className="workbook-table">
      <table aria-label={sheet.name}>
        <tbody>{sheet.cells.map((row, i) => <tr key={i}><th scope="row">{i + 1}</th>
          {row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div> : <p>{t('此工作表为空。', 'This worksheet is empty.')}</p>}
  </div>;
}
