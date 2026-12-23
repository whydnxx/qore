/** Reads a text file of unknown origin. Spreadsheets save as UTF-16 or Windows-1252 as well as UTF-8. */
export function decode(bytes: Uint8Array): string {
  const start =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
  let text: string;
  if (start) text = new TextDecoder(start).decode(bytes);
  else
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  // Postgres cannot store a zero character.
  return text.replace(/^\uFEFF/, '').replace(/\0/g, '');
}

/** The separator is whichever of these is most common in the first line, outside quotes. */
function separator(text: string) {
  const count: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '\n') break;
    else if (!quoted && ch in count) count[ch]++;
  }
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
}
export function parseCsv(text: string): string[][] {
  const sep = separator(text),
    rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.some((x) => x.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) endCell();
    else if (ch === '\n') endRow();
    else if (ch === '\r') {
      if (text[i + 1] !== '\n') endRow();
    } else cell += ch;
  }
  if (cell || row.length) endRow();
  // toCsv puts an apostrophe before anything a spreadsheet would run as a formula.
  return rows.map((r) => r.map((x) => x.replace(/^'(?='*[=+\-@\t\r])/, '').replace(/\r\n?/g, '\n')));
}
export const toCsv = (rows: string[][]) =>
  // The mark at the start makes Excel read the file as UTF-8.
  '\uFEFF' +
  rows
    .map((r) =>
      r
        .map((x) => {
          const safe = /^'*[=+\-@\t\r]/.test(x) ? `'${x}` : x;
          return /[",;\t\r\n]/.test(safe) || /^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\r\n') +
  '\r\n';
