import { EvidenceUnit } from '../../evidence/evidence.types';

export const IMAGE_ANALYSIS_POLICY = 'image-routing-v2';
export type ImageAnalysisMode = 'ocr' | 'auto' | 'describe';

// Every original or extracted image is eligible for vision. OCR text cannot
// establish whether the original pixels contain additional facts.
export function imageAnalysisReason(image: EvidenceUnit) {
  return image.data.representation === 'original_image'
    ? 'standalone_image'
    : 'embedded_image';
}
