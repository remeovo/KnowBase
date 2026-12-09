import { createHash } from 'node:crypto';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { maxPdfReviewText, pdfReviewTargets } from './pdf-review-targets';

type VisionInput = { bytes: Buffer; mime: string };
export const maxPdfReviewCalls = 4;

export function pdfReviewInput(
  image: EvidenceUnit,
  inputs: Map<string, VisionInput>,
) {
  const input = inputs.get(image.objectKeys[0]);
  if (
    !input?.bytes.length ||
    input.bytes.length > 4 * 1024 * 1024 ||
    !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(
      input.mime,
    ) ||
    image.text.length > maxPdfReviewText ||
    !pdfReviewTargets(image.text).length
  )
    return;
  return input;
}

export function pdfReviewCandidates(
  images: EvidenceUnit[],
  inputs: Map<string, VisionInput>,
) {
  const structural = images.filter(
    (image) =>
      image.data.pdfOcrReview === 'structure' ||
      image.data.pdfOcrReview === true,
  );
  const samples = images.filter(
    (image) => image.data.pdfOcrReview === 'sample',
  );
  // Rank ordinary regions from stable page coordinates and OCR rather than always checking the first one.
  const ranked = samples
    .filter((image) => pdfReviewInput(image, inputs))
    .map((image) => ({
      image,
      rank: createHash('sha256')
        .update(JSON.stringify([image.id, image.source.page, image.text]))
        .digest('hex'),
    }))
    .sort((a, b) => a.rank.localeCompare(b.rank));
  const sample = ranked[0]?.image;
  for (const image of samples) {
    if (image !== sample)
      image.data.pdfVisualReview = pdfReviewInput(image, inputs)
        ? 'not_selected'
        : 'unavailable';
  }
  if (!sample) return structural;
  const eligible = structural.filter((image) => pdfReviewInput(image, inputs));
  const beforeSample = new Set(eligible.slice(0, maxPdfReviewCalls - 1));
  return [
    ...structural.filter((image) => beforeSample.has(image)),
    sample,
    ...structural.filter((image) => !beforeSample.has(image)),
  ];
}
