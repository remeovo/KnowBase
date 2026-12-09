import { describe, expect, it } from 'vitest';
import { locateSource } from './source-location';

describe('locateSource', () => {
  it('resolves the native worksheet without deriving an address from Markdown', () => {
    const sheet = { sheet: '预算执行', cellRange: 'E7:F7' };
    expect(locateSource('application/vnd.ms-excel', [], sheet)).toEqual({
      kind: 'sheet',
      ...sheet,
    });
    expect(locateSource('application/pdf', [], sheet)).toEqual({
      kind: 'original',
    });
    expect(
      locateSource('application/vnd.ms-excel', [], {
        ...sheet,
        cellRange: 'invalid',
      }),
    ).toEqual({ kind: 'original' });
  });
  it('resolves a single verified snapshot anchor and falls back for legacy or mixed evidence', () => {
    const range = { start: 0, end: 20, source: { webAnchor: 'terms' } };
    expect(locateSource('application/json', [range])).toEqual({
      kind: 'web-snapshot',
      anchor: 'terms',
    });
    for (const other of [{}, { webAnchor: 'other' }])
      expect(
        locateSource('application/json', [
          range,
          { start: 20, end: 30, source: other },
        ]),
      ).toEqual({ kind: 'original' });
    expect(locateSource('text/plain', [range])).toEqual({
      kind: 'original',
    });
  });
  it('uses physical pages only when all indexed ranges agree', () => {
    const range = { start: 0, end: 20, source: { page: 2 } };
    expect(locateSource('application/pdf', [range])).toEqual({
      kind: 'pdf',
      page: 2,
    });
    expect(
      locateSource('application/pdf', [
        range,
        { start: 20, end: 30, source: { page: 3 } },
      ]),
    ).toEqual({ kind: 'original' });
    expect(
      locateSource('application/pdf', [
        {
          start: 10,
          end: 20,
          source: { partition: 2, bbox: [0, 0, 1, 1] },
        },
      ]),
    ).toEqual({ kind: 'original' });
  });

  it('reports the indexed slide and worksheet without inventing a cell', () => {
    expect(
      locateSource(
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        [
          {
            start: 10,
            end: 20,
            source: { slide: 2, slideOrderVerified: true },
          },
        ],
      ),
    ).toEqual({ kind: 'slide', slide: 2 });
    expect(
      locateSource(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        [
          {
            start: 10,
            end: 20,
            source: { sheet: 'Summary', rowStart: 1, rowEnd: 100 },
          },
        ],
      ),
    ).toEqual({ kind: 'sheet', sheet: 'Summary' });
  });
  it('returns native worksheet data cells without including repeated headers', () => {
    const mime =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const source = {
      sheet: 'Summary',
      worksheetColumns: 29,
      rowStart: 1,
      rowEnd: 12,
      tableId: 'table',
      tableRowStart: 4,
      tableRowEnd: 6,
    };
    expect(locateSource(mime, [{ start: 0, end: 15, source }])).toEqual({
      kind: 'sheet',
      sheet: 'Summary',
      cellRange: 'A4:AC6',
    });
    expect(
      locateSource(mime, [
        {
          start: 0,
          end: 15,
          source: { ...source, tableColumn: 27, tableRowEnd: 4 },
        },
      ]),
    ).toEqual({ kind: 'sheet', sheet: 'Summary', cellRange: 'AA4' });
    expect(
      locateSource(mime, [
        {
          start: 0,
          end: 15,
          source: { ...source, tableRowEnd: 13 },
        },
      ]),
    ).toEqual({ kind: 'sheet', sheet: 'Summary' });
  });
});
