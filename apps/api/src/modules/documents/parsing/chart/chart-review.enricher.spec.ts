import { afterEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EvidenceUnit } from '../../evidence/evidence.types';
import type { ParsedAsset, ParsedDocument } from '../file-parser.types';
import { runChartCalibration } from './chart-calibration.runner';
import { ChartReviewEnricher } from './chart-review.enricher';

vi.mock('./chart-calibration.runner', () => ({ runChartCalibration: vi.fn() }));
const run = vi.mocked(runChartCalibration);
const settings = {
  INGESTION_ASYNC_ENABLED: 'true',
  CHART_CALIBRATION_ENABLED: 'true',
  CHART_CALIBRATION_PYTHON: '/chart/python',
  CHART_CALIBRATION_MODEL_HOME: '/chart/models',
  CHART_CALIBRATION_MODEL_REVISION: 'test-ocr',
};
const bytes = Buffer.alloc(33);
Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
bytes.writeUInt32BE(600, 16);
bytes.writeUInt32BE(400, 20);
const asset: ParsedAsset = {
  type: 'image',
  url: '',
  objectKey: 'photo',
  contentType: 'image/png',
  sha256: 'f'.repeat(64),
};
const original: EvidenceUnit = {
  schema: 'evidence-v1',
  id: 'original-image',
  kind: 'image',
  text: 'OCR',
  producer: 'test',
  objectKeys: [asset.objectKey],
  source: { page: 1 },
  data: { representation: 'original_image' },
};
const parsed = (): ParsedDocument => ({
  markdown: 'OCR',
  assets: [asset],
  ready: true,
  warnings: [],
  parser: 'mineru',
  evidence: [structuredClone(original)],
});
const output = {
  schema: 'regular-month-chart-experiment-v1',
  status: 'partial',
  imageSha256: asset.sha256,
  approximate: true,
  dimensions: { width: 600, height: 400 },
  peak: {
    pixel: { x: 95, y: 90 },
    month: {
      month: '2022-10',
      extrapolated: false,
      anchors: [
        { label: '2022 SEP', pixel: 40 },
        { label: '2022 DEC', pixel: 190 },
      ],
    },
    ordinate: {
      value: 11.1,
      anchors: [
        { label: '12', pixel: 60 },
        { label: '10', pixel: 130 },
      ],
    },
  },
};

afterEach(() => {
  run.mockReset();
  vi.restoreAllMocks();
});

it('defaults off and ignores non-PNG or unbounded inputs', async () => {
  await new ChartReviewEnricher(
    new ConfigService({ CHART_CALIBRATION_ENABLED: 'false' }),
  ).enrich(parsed(), original, asset, bytes);
  const enabled = new ChartReviewEnricher(new ConfigService(settings));
  await enabled.enrich(
    parsed(),
    original,
    { ...asset, contentType: 'image/jpeg' },
    bytes,
  );
  const oversized = Buffer.from(bytes);
  oversized.writeUInt32BE(1601, 16);
  await enabled.enrich(parsed(), original, asset, oversized);
  expect(run).not.toHaveBeenCalled();
});

it('appends a single review candidate without touching Markdown or the original', async () => {
  const enabled = new ChartReviewEnricher(new ConfigService(settings));
  run.mockResolvedValue(output);
  const result = parsed();
  await enabled.enrich(result, original, asset, bytes);
  await enabled.enrich(result, original, asset, bytes);
  expect(result.markdown).toBe('OCR');
  expect(result.sections).toBeUndefined();
  expect(result.ready).toBe(false);
  expect(result.evidence).toHaveLength(2);
  expect(result.evidence?.[0]).toEqual(original);
  expect(result.evidence?.[1].data).toMatchObject({
    review: 'needs_review',
    ocrRevision: 'test-ocr',
  });
  expect(result.quality?.issues).toMatchObject([
    { code: 'CHART_CALIBRATION_REVIEW_REQUIRED' },
  ]);
});

it('leaves a busy, failed or unresolved extraction unchanged', async () => {
  const log = vi
    .spyOn(Logger.prototype, 'log')
    .mockImplementation(() => undefined);
  const warn = vi
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  const enabled = new ChartReviewEnricher(new ConfigService(settings));
  let unblock!: (value: unknown) => void;
  run.mockReturnValueOnce(
    new Promise((resolve) => {
      unblock = resolve;
    }),
  );
  const first = parsed(),
    second = parsed();
  const active = enabled.enrich(first, original, asset, bytes);
  await enabled.enrich(second, original, asset, bytes);
  expect(run).toHaveBeenCalledTimes(1);
  unblock({ status: 'unresolved' });
  await active;
  expect(first).toEqual(parsed());
  expect(second).toEqual(parsed());
  run.mockRejectedValueOnce(new Error('private OCR process response'));
  await enabled.enrich(second, original, asset, bytes);
  expect(second).toEqual(parsed());
  expect(
    log.mock.calls.map(([message]) => JSON.parse(message).outcome),
  ).toEqual(['busy', 'unresolved']);
  expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({
    event: 'ingestion.chart.review',
    outcome: 'failed',
    durationMs: expect.any(Number),
  });
  expect(JSON.stringify(warn.mock.calls)).not.toContain(
    'private OCR process response',
  );
});

it('does not swallow worker cancellation', async () => {
  const enabled = new ChartReviewEnricher(new ConfigService(settings));
  const abort = new AbortController();
  run.mockImplementationOnce(async (_image, _options, signal) => {
    abort.abort(new Error('portability cancellation'));
    signal.throwIfAborted();
  });
  const result = parsed();
  await expect(
    enabled.enrich(result, original, asset, bytes, abort.signal),
  ).rejects.toThrow('portability cancellation');
  expect(result).toEqual(parsed());
});
