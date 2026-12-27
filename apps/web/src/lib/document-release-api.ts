import { request } from './api';

export type ReleasePipeline = 'search' | 'rag' | 'kg';

export interface DocumentRelease {
  contentId: string;
  baseVersion: number;
  version: number;
  state: 'DRAFT' | 'PENDING_REVIEW' | 'REJECTED' | 'BUILDING';
  markdown: string;
  rejectionReason: string | null;
  readyPipelines: ReleasePipeline[];
  failedPipelines: ReleasePipeline[];
}

export interface WikiReleaseSelection {
  pageId: string;
  revision: number;
  stateVersion: number;
}

export interface WikiReleaseImpactPage {
  id: string;
  title: string;
  revision: number;
  stateVersion: number;
  hasDraft: boolean;
}

export interface DocumentReleaseImpact {
  baseVersion: number;
  version: number;
  pages: WikiReleaseImpactPage[];
  next: string | null;
  maxSelections: number;
}

export interface ReleaseReviewItem {
  id: string;
  title: string;
  version: number;
  submittedAt: string;
}

const path = (id: string) => `/documents/${id}/release`;
const json = (method: string, data: object) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

export const documentReleaseApi = {
  async read(id: string, signal?: AbortSignal) {
    const { release } = await request<{ release: DocumentRelease | null }>(
      path(id),
      { signal },
    );
    return release;
  },
  pending() {
    return request<ReleaseReviewItem[]>('/documents/releases/pending');
  },
  save(id: string, baseVersion: number, markdown: string, contentId?: string) {
    return request<{ contentId: string; version: number }>(
      path(id),
      json('PUT', { baseVersion, markdown, contentId }),
    );
  },
  change(
    id: string,
    action: 'submit' | 'retry' | 'discard',
    contentId: string,
  ) {
    return request<void>(`${path(id)}/${action}`, json('POST', { contentId }));
  },
  impact(id: string, contentId: string, signal?: AbortSignal, after?: string) {
    const params = new URLSearchParams({ contentId });
    if (after) params.set('after', after);
    return request<DocumentReleaseImpact>(`${path(id)}/impact?${params}`, {
      signal,
    });
  },
  review(
    id: string,
    contentId: string,
    approved: boolean,
    reason?: string,
    wikiDrafts?: WikiReleaseSelection[],
  ) {
    return request<void>(
      `${path(id)}/review`,
      json('POST', { contentId, approved, reason, wikiDrafts }),
    );
  },
  withdraw(id: string, version: number) {
    return request<void>(`${path(id)}/withdraw`, json('POST', { version }));
  },
};
