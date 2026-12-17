// RFC 4180 rows, as packages/bucket reads them: a quote may open anywhere in a
// field, CR, LF and CRLF all end a row, and a blank line is no row.

// A row of nothing but commas would otherwise become one array as long as the file.
const MAX_CELLS = 1000;

// Quote, comma, LF or CR.
const special = (c) => c === 34 || c === 44 || c === 10 || c === 13;

/**
 * Feeds text in pieces: `push(text)` as it comes, then `end()`. `onRow` gets
 * each row's cells. `strict` throws for a row with another number of fields
 * than the first, and for a quote anywhere but around a whole field.
 */
export function csvParser(onRow, { strict = false } = {}) {
  let row = [];
  let field = '';
  let quoted = false;
  // Strict reading counts a line of just `""` as a row of one empty field, not a blank line.
  let wasQuoted = false;
  let width = null;
  // What the last character of a piece leaves open for the first of the next.
  let afterQuote = false;
  let afterCr = false;
  const endField = () => {
    row.push(field);
    field = '';
    wasQuoted = false;
    if (row.length > MAX_CELLS) throw new Error('a row with too many columns');
  };
  const blank = () => field === '' && row.length === 0 && !(strict && wasQuoted);
  const endRow = () => {
    if (blank()) return;
    endField();
    if (strict && row.length !== (width ??= row.length)) throw new Error('a row with another number of fields than the header');
    onRow(row);
    row = [];
  };
  return {
    push(text) {
      let i = 0;
      if (text === '') return;
      if (afterCr && text[0] === '\n') i = 1;
      afterCr = false;
      while (i < text.length) {
        if (afterQuote) {
          afterQuote = false;
          if (text[i] === '"') {
            field += '"';
            i += 1;
          } else if (strict && !special(text.charCodeAt(i))) {
            throw new Error('text after a closing quote');
          } else quoted = false;
        } else if (quoted) {
          const at = text.indexOf('"', i);
          const to = at < 0 ? text.length : at;
          field += text.slice(i, to);
          i = to + 1;
          afterQuote = at >= 0;
        } else {
          let to = i;
          while (to < text.length && !special(text.charCodeAt(to))) to += 1;
          field += text.slice(i, to);
          i = to + 1;
          const c = text[to];
          if (c === '"') {
            if (strict && field !== '') throw new Error('a quote inside a field');
            quoted = true;
            wasQuoted = true;
          }
          else if (c === ',') endField();
          else if (c === '\n') endRow();
          else if (c === '\r') {
            endRow();
            if (text[i] === '\n') i += 1;
            else afterCr = i === text.length;
          }
        }
      }
    },
    end() {
      if (quoted && !afterQuote) throw new Error('an unclosed quote');
      if (!blank()) endRow();
    },
  };
}

/** Every row of a whole file, with a leading BOM dropped since spreadsheets add one. */
export function csvRows(text, options) {
  const rows = [];
  const parser = csvParser((row) => rows.push(row), options);
  parser.push(text.startsWith('﻿') ? text.slice(1) : text);
  parser.end();
  return rows;
}

const cell = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

export const csvLine = (cells) => `${cells.map(cell).join(',')}\n`;

export const toCsv = (rows) => rows.map(csvLine).join('');
