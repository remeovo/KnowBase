import { describe, expect, it } from 'vitest';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { imageAnalysisReason } from './image-analysis-policy';

describe('image analysis routing', () => {
  it.each([
    '订单编号：KC-481\n金额：260元\n负责人：张三',
    '模式一：全量\n模式二：灰度\n生效日期：12月6日',
    '项目名称：文件审批\n阶段：处理中\n负责人：李四',
    '阶段一：登记\n结果一：审核\n结果二：归档',
    '采购编号：CB-091\n商品名称：空气开关\n采购数量：12件',
    'Product: Chart Paper\nQuantity: 80\nCurrency: CNY',
    '',
  ])('keeps standalone image eligible regardless of OCR: %s', (text) => {
    expect(
      imageAnalysisReason({
        text,
        data: { representation: 'original_image' },
      } as EvidenceUnit),
    ).toBe('standalone_image');
  });

  it.each(['chart', 'table', 'equation', 'image'])(
    'keeps extracted %s eligible',
    (blockType) => {
      expect(
        imageAnalysisReason({
          text: '字段：A\n数量：2',
          data: { blockType },
        } as EvidenceUnit),
      ).toBe('embedded_image');
    },
  );
});
