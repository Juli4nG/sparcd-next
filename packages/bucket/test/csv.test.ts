import { describe, expect, it, vi } from 'vitest';
import { COLUMNS, parseCsv, parseTable, serializeTable, toCsv, type Media, type Observation } from '../src';
import { sortTable } from '../src/csv';

describe('csv', () => {
  it('refuses malformed files instead of reading them wrongly', () => {
    expect(() => parseCsv('a,b\n"1,2\n3,4\n')).toThrow(/unclosed quote/);
    expect(() => parseCsv('a,a\n1,2\n')).toThrow(/repeats/);
  });

  it('has the Camtrap DP 1.0 column counts', () => {
    expect([COLUMNS.deployments.length, COLUMNS.media.length, COLUMNS.observations.length]).toEqual([24, 11, 28]);
  });

  it('quotes only fields that need it and round-trips them', () => {
    const rows = [{ a: 'plain', b: 'with, comma', c: 'say "hi"' }, { a: 'two\nlines', b: '', c: 'cr\rhere' }];
    const text = toCsv(['a', 'b', 'c'], rows);
    expect(text).toBe('a,b,c\nplain,"with, comma","say ""hi"""\n"two\nlines",,"cr\rhere"\n');
    expect(parseCsv(text)).toEqual(rows);
  });

  it('reads CRLF, a BOM, unknown columns and missing columns', () => {
    const text = '﻿mediaID,extra,timestamp\r\nm1,x,2026-11-02T06:15:03-07:00\r\n\r\n';
    const [row] = parseTable('media', text);
    expect(row.mediaID).toBe('m1');
    expect(row.timestamp).toBe('2026-11-02T06:15:03-07:00');
    expect(row.fileName).toBe('');
    expect(Object.keys(row)).toEqual([...COLUMNS.media]);
  });

  it('reads rows with quotes, line ends in a field, blank lines and plain rows mixed', () => {
    const text = 'a,b\n1,2\n"x,y","l\nm"\n\n3,"say ""hi"""\r\n4\r5,6,7\n""\n8,9';
    expect(parseCsv(text)).toEqual([
      { a: '1', b: '2' }, { a: 'x,y', b: 'l\nm' }, { a: '3', b: 'say "hi"' }, { a: '4', b: '' }, { a: '5', b: '6' }, { a: '8', b: '9' },
    ]);
    expect(() => parseCsv('a,b\n1,2\n"3,4\n5,6')).toThrow('unclosed quote');
  });

  it('reads a big file with either line end in step with its size', () => {
    const time = (rows: number, end: string) => {
      const text = `a,b${end}${`1,2${end}`.repeat(rows)}`;
      const start = performance.now();
      expect(parseCsv(text)).toHaveLength(rows);
      return performance.now() - start;
    };
    // Looking through the rest of the file for each row would take minutes.
    for (const end of ['\n', '\r\n', '\r']) expect(time(300_000, end)).toBeLessThan(4000);
  });

  it('writes the full column set in FORMAT.md row order, comparing times as instants', () => {
    const media = (mediaID: string, deploymentID: string, timestamp: string): Media => ({
      mediaID, deploymentID, timestamp, filePath: `Media/${mediaID}/a.jpg`, filePublic: 'true', fileMediatype: 'image/jpeg',
    });
    const text = serializeTable('media', [
      media('c', 'site-b_2026-11-17', '2026-11-02T06:00:00-07:00'),
      // 06:30-06:00 is 12:30Z, before 06:00-07:00 (13:00Z) though its text sorts after.
      media('b', 'site-a_2026-11-17', '2026-11-02T06:30:00-06:00'),
      media('a', 'site-a_2026-11-17', '2026-11-02T06:00:00-07:00'),
    ]);
    const lines = text.split('\n');
    expect(lines[0]).toBe(COLUMNS.media.join(','));
    expect(lines.slice(1, 4).map((l) => l.split(',')[0])).toEqual(['b', 'a', 'c']);
    expect(lines[1].split(',')).toHaveLength(11);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('breaks ties by photo then tag, treats an unreadable time as a tie, and parses each time once', () => {
    const tag = (observationID: string, mediaID: string, eventStart: string) => ({ observationID, mediaID, eventStart, deploymentID: 'd' }) as Observation;
    const early = '2026-11-02T06:00:00-07:00';
    const rows = [
      tag('4', 'm3', '2026-11-02T06:00:01-07:00'), tag('3', 'm2', early), tag('2', 'm1', '2026-11-02T07:00:00-06:00'), tag('1', 'm1', early),
    ];
    const parse = vi.spyOn(Date, 'parse');
    expect(sortTable('observations', rows).map((o) => o.observationID)).toEqual(['1', '2', '3', '4']);
    expect(parse).toHaveBeenCalledTimes(rows.length);
    parse.mockRestore();
    expect(rows.map((o) => o.observationID)).toEqual(['4', '3', '2', '1']);
    expect(sortTable('observations', [tag('2', 'm2', ''), tag('1', 'm1', early)]).map((o) => o.observationID)).toEqual(['1', '2']);
  });
});
