import type { DynamicTable } from './market';
import { columnLabel } from './market';

/**
 * CSV export helpers.
 *
 * Formula-injection protection: string cells that begin with (or whose leading
 * whitespace is followed by) = + - @ TAB or CR are prefixed with a single quote
 * before CSV quoting. Numeric values stay numeric so legitimate negative
 * numbers are not corrupted.
 */

export function csvCell(value: unknown): string {
  let text: string;
  let isString = false;
  if (value === null || value === undefined) {
    text = '';
  } else if (typeof value === 'boolean') {
    text = value ? '是' : '否';
  } else if (typeof value === 'number' || typeof value === 'bigint') {
    text = String(value);
  } else if (typeof value === 'string') {
    text = value;
    isString = true;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
    isString = true;
  }

  if (isString) {
    // Neutralise spreadsheet formulas. Also cover strings like "  =SUM(A1)".
    if (/^[\t\r]/.test(text) || /^\s*[=+\-@]/.test(text)) {
      text = `'${text}`;
    }
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Build an Excel-friendly CSV from a DynamicTable. Empty string when there is nothing to export. */
export function tableToCsv(table: Pick<DynamicTable, 'columns' | 'rows'>, useHeaderLabels = true): string {
  if (!table.columns.length || !table.rows.length) return '';
  const header = table.columns.map((key) => csvCell(useHeaderLabels ? columnLabel(key) : key));
  const lines = table.rows.map((row) => table.columns.map((key) => csvCell(row[key])).join(','));
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

export function buildCsv(table: Pick<DynamicTable, 'columns' | 'rows'>, useHeaderLabels = true): string {
  return tableToCsv(table, useHeaderLabels);
}

export function downloadTextFile(filename: string, text: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function csvFilename(prefix: string, suffix: string): string {
  const safe = suffix.replace(/[^a-zA-Z0-9_-]/g, '');
  return `${prefix}-${safe}.csv`;
}

export function csvPreview(table: Pick<DynamicTable, 'columns' | 'rows'>, maxRows = 5): string {
  const preview = { columns: table.columns, rows: table.rows.slice(0, maxRows) };
  return tableToCsv(preview);
}
