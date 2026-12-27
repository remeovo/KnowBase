import { describe, expect, it } from 'vitest';
import type { ParsedAsset } from '../parsing/file-parser.types';
import type { EvidenceUnit } from './evidence.types';
import { chartPeakEvidence } from './chart-peak-evidence';

const asset: ParsedAsset = {
  type: 'image',
  contentType: 'image/png',
  objectKey: 'chart.png',
  url: '',
  sha256: 'a'.repeat(64),
};
const original: EvidenceUnit = {
  schema: 'evidence-v1',
  id: 'original-image',
  kind: 'image',
  source: { page: 1 },
  objectKeys: [asset.objectKey],
  text: 'Original',
  producer: 'fixture',
  data: { representation: 'original_image' },
};
const candidate = {
  schema: 'regular-month-chart-experiment-v1',
  status: 'partial',
  approximate: true,
  imageSha256: asset.sha256,
  dimensions: { width: 300, height: 200 },
  peak: {
    pixel: { x: 91, y: 40 },
    month: {
      month: '2022-04',
      extrapolated: false,
      anchors: [
        { pixel: 40, label: '2022 MAR' },
        { pixel: 130, label: '2022 MAY' },
      ],
    },
    ordinate: {
      value: 11.095,
      anchors: [
        { pixel: 30, label: '12' },
        { pixel: 60, label: '9' },
      ],
    },
  },
};

describe('chart peak review evidence', () => {
  it('creates a separate review record linked to the original asset, with approximate wording', () => {
    const result = chartPeakEvidence(original, asset, candidate);
    expect(result).toMatchObject({
      kind: 'chart_calibration',
      id: 'chart-peak-original-image',
      objectKeys: [asset.objectKey],
      data: {
        review: 'needs_review',
        inputEvidenceId: original.id,
        inputSha256: candidate.imageSha256,
        peak: candidate.peak,
      },
      text: expect.stringContaining('约 11.1（单位以原图为准）'),
    });
    expect(original.text).toBe('Original');
    expect(result?.data).not.toHaveProperty('markdownStart');
  });

  it('does not project an invalid, extrapolated or unbound reading', () => {
    for (const input of [
      null,
      { ...candidate, imageSha256: 'b'.repeat(64) },
      { ...candidate, status: 'unresolved' },
      { ...candidate, peak: { ...candidate.peak, pixel: { x: 131, y: 40 } } },
      {
        ...candidate,
        peak: {
          ...candidate.peak,
          month: { ...candidate.peak.month, extrapolated: true },
        },
      },
    ]) {
      expect(chartPeakEvidence(original, asset, input)).toBeUndefined();
    }
    expect(
      chartPeakEvidence(
        original,
        { ...asset, objectKey: 'other.png' },
        candidate,
      ),
    ).toBeUndefined();
    expect(
      chartPeakEvidence(
        { ...original, data: { representation: 'visual_description' } },
        asset,
        candidate,
      ),
    ).toBeUndefined();
  });
});
