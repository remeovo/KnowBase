import { describe, expect, it } from 'vitest';
import { pdfOcrForm } from './pdf-ocr-form';
import { PdfTableNormalizer } from './pdf-table-normalizer';

const form = [
  '```',
  'Read the worksheet before completing the blank fields.',
  '   1   Find the amount.                     1 $',
  '   2   Complete the following steps.',
  '       a Find the first amount.             2a $',
  '         Use the second amount from the chart',
  '         "Value" is the amount to enter on line 2b.             2b $',
  '       c Add the two amounts.               2c $',
  '   3   Enter 26 for biweekly pay.            3',
  '```',
].join('\n');

describe('OCR form instructions', () => {
  it('uses the matching field and text to restore the missing step label', () => {
    expect(pdfOcrForm(form)).toBe(
      [
        'Read the worksheet before completing the blank fields.',
        '**1.** Find the amount. \\$',
        '**2.** Complete the following steps.',
        '**2a.** Find the first amount. \\$',
        '**2b.** Use the second amount from the chart "Value" is the amount to enter on line 2b. \\$',
        '**2c.** Add the two amounts. \\$',
        '**3.** Enter 26 for biweekly pay.',
      ].join('\n\n'),
    );
    expect(pdfOcrForm(form.replace('         Use', '       b Use'))).toBe(
      pdfOcrForm(form),
    );
  });

  it.each([
    form.replace('on line 2b.', 'below.'),
    form.replace('2b $', '2d $'),
    form.replace('2c $', '2c $200'),
    form.replace('       c Add', '         Add'),
    form.replace('   3   Enter', '   4   Enter'),
    form.replace('the chart\n', 'the chart\n\n'),
    '```\nItem       Price\nDeposit    -200\nRefund     +300\n```',
  ])(
    'leaves uncertain layouts and data grids for the table path',
    (input) => {
      expect(pdfOcrForm(input)).toBeUndefined();
    },
  );

  it('requires OCR provenance and retains an explicit manual review state', () => {
    const normalize = (ocr: boolean, captions: string[]) =>
      new PdfTableNormalizer(ocr).normalize(form, captions, 3, 1);
    expect(normalize(true, []).issues.map(({ code }) => code)).toEqual([
      'PDF_OCR_FORM_REVIEW',
    ]);
    expect(normalize(false, []).content).toBe(form);
    expect(normalize(true, ['Table 1. Amounts']).content).toBe(form);
  });
});
