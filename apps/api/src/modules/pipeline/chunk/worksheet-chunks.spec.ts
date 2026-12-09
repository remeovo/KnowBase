import { describe, expect, it, vi } from 'vitest';
import type { EvidenceUnit } from '../../documents/evidence/evidence.types';
import { worksheetChunks } from './worksheet-chunks';
import { WorksheetChunksService } from './worksheet-chunks.service';

const row = (
  sheet: string,
  number: number,
  cells: unknown[],
  state: string | undefined = 'visible',
): EvidenceUnit => ({
  schema: 'evidence-v1',
  id: 'row',
  kind: 'worksheet_row',
  source: { sheet, rowStart: number, rowEnd: number },
  objectKeys: [],
  text: '',
  producer: 'fixture',
  data: { cells, sheetState: state },
});

describe('worksheet retrieval chunks', () => {
  it('preserves physical coordinates, blanks, zeros, negative values and formula cache state', () => {
    const chunks = worksheetChunks(
      [
        row('费用', 1, [{ address: 'B1', text: '金额' }]),
        row('费用', 3, [
          { address: 'A3', text: '退款' },
          { address: 'B3', text: '-2.25' },
          { address: 'C3', text: '0', value: 0 },
          { address: 'D3', text: '', value: null },
          { address: 'E3', text: '', coveredBy: 'D3' },
          {
            address: 'F3',
            text: '',
            formula: 'SUM(B3:C3)',
            hasCachedResult: false,
          },
          {
            address: 'G3',
            text: '0',
            formula: 'C3',
            hasCachedResult: true,
          },
        ]),
        row('付款', 3, [{ address: 'A3', text: '定金' }]),
      ],
      1000,
    );
    expect(chunks[1]).toMatchObject({
      worksheet: { sheet: '费用', cellRange: 'A3:G3' },
      ranges: [],
    });
    expect(chunks[1].content.split('\n')).toEqual([
      '工作表：费用',
      '工作表第 1 行：B1 金额',
      '费用!A3 退款',
      '费用!B3 -2.25',
      '费用!C3 0',
      '费用!D3 空白',
      '费用!E3 合并至 D3',
      '费用!F3 公式 =SUM(B3:C3)，无缓存结果（未保存计算结果）',
      '费用!G3 公式 =C3，缓存结果为 0',
    ]);
    expect(chunks[2].content).toBe('工作表：付款\n付款!A3 定金');
  });

  it('skips hidden and unverified sheets and wrong-row cells', () => {
    expect(
      worksheetChunks(
        [
          row('隐藏', 2, [{ address: 'A2', text: 'secret' }], 'hidden'),
          row('旧版', 2, [{ address: 'A2', text: 'unknown' }], ''),
          row('公开', 2, [null, { address: 'A3', text: 'wrong row' }]),
        ],
        1000,
      ),
    ).toEqual([]);
  });

  it('cuts wide rows at cells and bounds excerpts without dropping following cells', () => {
    const chunks = worksheetChunks(
      [
        row('S', 2, [
          { address: 'A2', text: '🙂'.repeat(100) },
          { address: 'B2', text: '保留' },
        ]),
      ],
      34,
    );
    expect(chunks.map((chunk) => chunk.worksheet?.cellRange)).toEqual([
      'A2',
      'B2',
    ]);
    expect(chunks.every((chunk) => chunk.content.length <= 34)).toBe(true);
    expect(chunks[0].content).toMatch(/🙂…$/u);
    expect(chunks[1].content).toContain('S!B2 保留');
  });

  it('reads only worksheet evidence for the requested document revision', async () => {
    const evidence = { worksheetRows: vi.fn().mockResolvedValue([]) };
    const service = new WorksheetChunksService(
      evidence as any,
      { options: { size: 1000 } } as any,
    );
    await expect(
      service.forContent('doc', 'revision', 'guide.pdf'),
    ).resolves.toEqual([]);
    expect(evidence.worksheetRows).not.toHaveBeenCalled();
    await expect(
      service.forContent('doc', 'revision', 'report.XLSX'),
    ).resolves.toEqual([]);
    expect(evidence.worksheetRows).toHaveBeenCalledWith('doc', 'revision');
    evidence.worksheetRows.mockRejectedValueOnce(
      new Error('storage offline'),
    );
    await expect(
      service.forContent('doc', 'revision', 'report.xlsx'),
    ).rejects.toThrow('storage offline');
  });
});
