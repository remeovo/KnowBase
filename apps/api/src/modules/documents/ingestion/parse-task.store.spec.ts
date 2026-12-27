import { expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
vi.mock('../entities/document.entity', () => ({
  Document: class {},
  DocumentParseStatus: {},
}));
import { ParseTaskStore } from './parse-task.store';

it('document checkpoints ignore retired media configuration and track active XLS and vision settings', () => {
  const fingerprint = (settings: Record<string, string>) =>
    new ParseTaskStore({} as any, {} as any, new ConfigService(settings))
      .fingerprint;
  const baseline = fingerprint({});
  for (const settings of [
    { ASR_LANGUAGE: 'zh' },
    { ASR_HOTWORDS: '消息队列' },
    { MEDIA_PYTHON: '/obsolete/python', ASR_MODEL_PATH: '/obsolete/model' },
  ])
    expect(fingerprint(settings)).toBe(baseline);
  expect(fingerprint({ XLS_EVIDENCE_PYTHON: '/xls/python' })).not.toBe(
    baseline,
  );
  expect(fingerprint({ VISION_MODEL_REVISION: 'changed' })).not.toBe(baseline);
});

it('changes checkpoint identity only when chart calibration is enabled', () => {
  const fingerprint = (settings: Record<string, string>) =>
    new ParseTaskStore({} as any, {} as any, new ConfigService(settings))
      .fingerprint;
  const enabled = {
    INGESTION_ASYNC_ENABLED: 'true',
    CHART_CALIBRATION_ENABLED: 'true',
    CHART_CALIBRATION_PYTHON: '/chart/python',
    CHART_CALIBRATION_MODEL_HOME: '/chart/models',
    CHART_CALIBRATION_MODEL_REVISION: 'ocr-v1',
  };
  expect(fingerprint({ ...enabled, CHART_CALIBRATION_ENABLED: 'false' })).toBe(
    fingerprint({}),
  );
  expect(fingerprint(enabled)).not.toBe(fingerprint({}));
  expect(
    fingerprint({ ...enabled, CHART_CALIBRATION_MODEL_REVISION: 'ocr-v2' }),
  ).not.toBe(fingerprint(enabled));
  expect(() =>
    fingerprint({ ...enabled, CHART_CALIBRATION_TIMEOUT_MS: '30001' }),
  ).toThrow('CHART_CALIBRATION_TIMEOUT_MS');
  expect(() =>
    fingerprint({ ...enabled, CHART_CALIBRATION_PYTHON: 'python3' }),
  ).toThrow('absolute');
  expect(() =>
    fingerprint({ ...enabled, INGESTION_ASYNC_ENABLED: 'false' }),
  ).toThrow('INGESTION_ASYNC_ENABLED');
});
