import { z } from 'zod';
import type { ParsedAsset } from '../parsing/file-parser.types';
import type { EvidenceUnit } from './evidence.types';

const coordinate = z.number().min(0).max(1600);
const anchor = z.object({
  pixel: coordinate,
  label: z.string().trim().min(1).max(32),
});
const bracket = z.tuple([anchor, anchor]);
const peakCandidate = z.object({
  schema: z.literal('regular-month-chart-experiment-v1'),
  status: z.enum(['calibrated', 'partial']),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  approximate: z.literal(true),
  dimensions: z.object({
    width: z.int().min(160).max(1600),
    height: z.int().min(120).max(1200),
  }),
  peak: z.object({
    pixel: z.object({ x: coordinate, y: coordinate }),
    month: z.object({
      month: z.string().regex(/^[12]\d{3}-(?:0[1-9]|1[0-2])$/u),
      anchors: bracket,
      extrapolated: z.literal(false),
    }),
    ordinate: z.object({ value: z.number(), anchors: bracket }),
  }),
});

function bracketing(
  point: number,
  limit: number,
  anchors: z.infer<typeof bracket>,
) {
  const [first, second] = anchors;
  return (
    first.pixel < second.pixel &&
    second.pixel < limit &&
    first.pixel <= point &&
    point <= second.pixel
  );
}

export function chartPeakEvidence(
  original: EvidenceUnit,
  asset: ParsedAsset,
  candidate: unknown,
): EvidenceUnit | undefined {
  if (
    original.kind !== 'image' ||
    original.data.representation !== 'original_image' ||
    original.objectKeys.length !== 1 ||
    original.objectKeys[0] !== asset.objectKey ||
    asset.type !== 'image' ||
    asset.contentType !== 'image/png' ||
    !/^[\w-]{1,89}$/u.test(original.id)
  )
    return undefined;
  const result = peakCandidate.safeParse(candidate);
  if (!result.success || result.data.imageSha256 !== asset.sha256)
    return undefined;
  const { peak, imageSha256, dimensions, schema } = result.data;
  if (
    !bracketing(peak.pixel.x, dimensions.width, peak.month.anchors) ||
    !bracketing(peak.pixel.y, dimensions.height, peak.ordinate.anchors)
  )
    return undefined;
  return {
    schema: 'evidence-v1',
    id: `chart-peak-${original.id}`,
    kind: 'chart_calibration',
    source: { ...original.source },
    objectKeys: [asset.objectKey],
    producer: schema,
    text: `图表峰值候选（需核对）：约 ${peak.month.month}，纵轴读数约 ${Number(peak.ordinate.value.toPrecision(3))}（单位以原图为准）。`,
    data: {
      review: 'needs_review',
      inputEvidenceId: original.id,
      inputSha256: imageSha256,
      approximate: true,
      dimensions,
      peak,
    },
  };
}
