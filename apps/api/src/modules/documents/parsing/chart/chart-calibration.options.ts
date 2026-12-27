import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { integerOption } from '../../../ingestion/numeric-option';

export const CHART_REVIEW_STRATEGY = 'standalone-png-chart-review-v1';

export function chartCalibrationOptions(config: ConfigService) {
  const enabled = config.get<string>('CHART_CALIBRATION_ENABLED', 'false');
  if (enabled === 'false') return null;
  if (enabled !== 'true') throw new Error('Invalid CHART_CALIBRATION_ENABLED');
  if (
    ![true, 'true'].includes(
      config.get<string | boolean>('INGESTION_ASYNC_ENABLED', false),
    )
  )
    throw new Error('Chart calibration requires INGESTION_ASYNC_ENABLED=true');
  const python = config.get<string>('CHART_CALIBRATION_PYTHON', '').trim();
  const modelHome = config
    .get<string>('CHART_CALIBRATION_MODEL_HOME', '')
    .trim();
  const revision = config
    .get<string>('CHART_CALIBRATION_MODEL_REVISION', '')
    .trim();
  const timeout = integerOption(config, 'CHART_CALIBRATION_TIMEOUT_MS', 8000);
  if (
    !isAbsolute(python) ||
    !isAbsolute(modelHome) ||
    !/^[\w.:-]{1,100}$/u.test(revision)
  )
    throw new Error(
      'Chart calibration requires absolute Python/model paths and a fixed model revision',
    );
  if (timeout < 1000 || timeout > 30000)
    throw new Error(
      'CHART_CALIBRATION_TIMEOUT_MS must be between 1000 and 30000',
    );
  return { python, modelHome, revision, timeout };
}

export function chartScripts() {
  return [
    resolve(__dirname, '../../../../../../scripts/chart'),
    resolve(__dirname, '../../../../../scripts/chart'),
  ].find(
    (directory) =>
      existsSync(resolve(directory, 'chart-calibration.cjs')) &&
      existsSync(resolve(directory, 'chart-ocr.py')),
  );
}
