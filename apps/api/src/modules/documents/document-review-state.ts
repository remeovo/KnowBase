import { Document, DocumentStatus } from './entities/document.entity';

export function markPendingReview(document: Document): void {
  document.status = DocumentStatus.PENDING_REVIEW;
  document.submittedAt = new Date();
  document.rejectionReason = null;
}
