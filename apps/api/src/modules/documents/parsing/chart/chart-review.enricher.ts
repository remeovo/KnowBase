import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { performance } from 'node:perf_hooks';
import { chartPeakEvidence } from '../../evidence/chart-peak-evidence';
import type { EvidenceUnit } from '../../evidence/evidence.types';
import type { ParsedAsset, ParsedDocument } from '../file-parser.types';
import { chartCalibrationOptions } from './chart-calibration.options';
import { runChartCalibration } from './chart-calibration.runner';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
type ChartOutcome =
  | 'candidate'
  | 'unresolved'
  | 'invalid'
  | 'busy'
  | 'timeout'
  | 'failed'
  | 'canceled';

function supportedImage(bytes: Buffer, asset: ParsedAsset) {
  if (
    asset.contentType !== 'image/png' ||
    !asset.sha256 ||
    bytes.length < 33 ||
    bytes.length > 2 * 1024 * 1024 ||
    !bytes.subarray(0, 16).equals(png)
  )
    return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width >= 160 && width <= 1600 && height >= 120 && height <= 1200;
}

@Injectable()
export class ChartReviewEnricher {
  private readonly options;
  private busy = false;
  private readonly logger = new Logger(ChartReviewEnricher.name);

  constructor(config: ConfigService) {
    this.options = chartCalibrationOptions(config);
  }

  async enrich(
    result: ParsedDocument,
    original: EvidenceUnit,
    asset: ParsedAsset,
    bytes: Buffer,
    signal?: AbortSignal,
    documentId?: string,
  ) {
    if (
      !this.options ||
      !supportedImage(bytes, asset) ||
      result.quality?.status === 'failed' ||
      result.evidence?.some(({ id }) => id === `chart-peak-${original.id}`)
    )
      return;
    signal?.throwIfAborted();
    const started = performance.now();
    const report = (outcome: ChartOutcome) => {
      const event = JSON.stringify({
        event: 'ingestion.chart.review',
        documentId,
        outcome,
        durationMs: performance.now() - started,
      });
      if (
        outcome === 'timeout' ||
        outcome === 'failed' ||
        outcome === 'invalid'
      )
        this.logger.warn(event);
      else this.logger.log(event);
    };
    if (this.busy) {
      report('busy');
      return;
    }
    this.busy = true;
    const deadline = AbortSignal.timeout(this.options.timeout);
    const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let candidate: unknown;
    try {
      candidate = await runChartCalibration(bytes, this.options, budget);
      budget.throwIfAborted();
    } catch {
      report(
        signal?.aborted ? 'canceled' : deadline.aborted ? 'timeout' : 'failed',
      );
      signal?.throwIfAborted();
      return;
    } finally {
      this.busy = false;
    }
    const evidence = chartPeakEvidence(original, asset, candidate);
    if (!evidence) {
      const noPeak =
        candidate &&
        typeof candidate === 'object' &&
        'status' in candidate &&
        (candidate.status === 'unresolved' ||
          (candidate.status === 'partial' && !('peak' in candidate)));
      report(noPeak ? 'unresolved' : 'invalid');
      return;
    }
    evidence.data.ocrRevision = this.options.revision;
    const issue = {
      code: 'CHART_CALIBRATION_REVIEW_REQUIRED',
      evidenceId: evidence.id,
      page: original.source.page,
      message: '图表峰值为原图推算，请对照原图核对；候选不会写入问答正文。',
    };
    (result.evidence ??= []).push(evidence);
    result.ready = false;
    result.quality = {
      status: 'needs_review',
      issues: [...(result.quality?.issues ?? []), issue],
    };
    result.warnings = [...new Set([...result.warnings, issue.message])];
    report('candidate');
  }
}
