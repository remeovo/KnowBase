import { createApiError } from './api-error';
import { validateUploadFile } from './document-upload';
import { requestJson } from './http-request';

/**
 * Knowbase 文档模块 API 客户端。
 * 与 apps/api 的 NestJS 接口契约对齐（全局前缀 /api/v1）。
 *
 */

export interface Workspace {
  id: string;
  name: string;
  kind: 'PERSONAL' | 'ORGANIZATION';
  role: 'ADMIN' | 'MEMBER';
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: 'ADMIN' | 'MEMBER';
  team: string | null;
  superAdmin?: boolean;
  evaluationMaintainer?: boolean;
  workspace?: Workspace;
}

const AUTH_TOKEN_KEY = 'knowbase-access-token';
const AUTH_USER_KEY = 'knowbase-auth-user';

export const authStorage = {
  getToken: () => sessionStorage.getItem(AUTH_TOKEN_KEY),
  getUser: (): AuthUser | null => {
    const raw = sessionStorage.getItem(AUTH_USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as AuthUser;
    } catch {
      authStorage.clear();
      return null;
    }
  },
  set: (auth: { accessToken: string; user: AuthUser }) => {
    sessionStorage.setItem(AUTH_TOKEN_KEY, auth.accessToken);
    sessionStorage.setItem(AUTH_USER_KEY, JSON.stringify(auth.user));
    window.dispatchEvent(new Event('knowbase-auth-changed'));
  },
  clear: () => {
    sessionStorage.removeItem(AUTH_TOKEN_KEY);
    sessionStorage.removeItem(AUTH_USER_KEY);
    window.dispatchEvent(new Event('knowbase-auth-changed'));
  },
  subscribe: (listener: () => void) => {
    window.addEventListener('knowbase-auth-changed', listener);
    return () => window.removeEventListener('knowbase-auth-changed', listener);
  },
};

export const CURRENT_USER_ID = authStorage.getUser()?.id ?? 'anonymous';

export type DocumentStatus =
  'DRAFT' | 'PENDING_REVIEW' | 'PUBLISHED' | 'REJECTED';
export type DocumentParseStatus = 'PENDING' | 'READY' | 'FAILED';

export interface DocumentMeta {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  storageKey: string;
  contentId: string;
  uploaderId: string;
  category: string | null;
  team: string | null;
  tags: string[];
  status: DocumentStatus;
  sourceWithdrawn?: boolean;
  parseStatus: DocumentParseStatus;
  parseError: string | null;
  rejectionReason: string | null;
  version: number;
  permissions: Record<string, unknown>;
  statistics: Record<string, number>;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentContent {
  contentId: string;
  markdown: string;
  parser: string;
  warnings: string[];
  version: number;
  assets: unknown[];
  characterCount: number;
  quality?: {
    status: 'accepted' | 'needs_review' | 'failed';
    issues: Array<{ code: string; page?: number; message: string }>;
  };
  provenance?: Record<string, string>;
  tables?: DocumentTableEvidence[];
  evidenceManifest?: { count: number; digest: string };
}

export interface DocumentEvidence {
  id: string;
  kind: string;
  source: {
    page?: number;
    slide?: number;
    sheet?: string;
    rowStart?: number;
    rowEnd?: number;
    cellRange?: string;
    startMs?: number;
    endMs?: number;
    bbox?: number[];
    tableContinuation?: { row: number; page: number };
  };
  objectKeys: string[];
  text: string;
  producer: string;
  data: Record<string, unknown>;
}
export interface EvidencePage {
  contentId: string;
  total: number;
  offset: number;
  limit: number;
  items: DocumentEvidence[];
}
export interface ParseTableCorrection {
  id: string;
  kind: 'merged-title' | 'split-row';
  pages: number[];
  before: string[][];
  after: string[];
}

export interface ParseDraft {
  contentId: string;
  markdown: string;
  warnings: string[];
  quality?: DocumentContent['quality'];
  evidenceManifest?: { count: number; digest: string };
  ready?: boolean;
  tableCorrections?: ParseTableCorrection[];
}

export interface DocumentTableEvidence {
  schema: 'table-v1';
  id: string;
  format: 'html' | 'markdown';
  rowCount: number;
  columnCount: number;
  headerRows: number[];
  caption?: string;
  start: number;
  end: number;
  source?: {
    page?: number;
    slide?: number;
    sheet?: string;
    rowStart?: number;
    rowEnd?: number;
    blockIndex?: number;
    bbox?: number[];
    partition?: number;
  };
  cells: Array<{
    row: number;
    column: number;
    rowSpan: number;
    columnSpan: number;
    text: string;
    header: boolean;
    scope?: 'row' | 'col' | 'rowgroup' | 'colgroup';
  }>;
}

export interface DocumentDetail extends DocumentMeta {
  content?: DocumentContent;
  ingestion?: {
    canManage: boolean;
    task: {
      id?: string;
      hasDraft?: boolean;
      state: string;
      stage: string;
      attempts: number;
      updatedAt: string;
    } | null;
  };
}

export interface DocumentListResult {
  items: DocumentMeta[];
  page: number;
  pageSize: number;
  total: number;
}

export type AnswerSourceType = 'keyword' | 'semantic' | 'graph';

// Half-open UTF-16 offsets into the original candidate content (String.slice).
export interface AnswerContentRange {
  start: number;
  end: number;
}

export interface SourceReference {
  version: number;
  contentId: string;
  generation: string;
  chunkIndex: number;
}

export interface SourceImage {
  evidenceId: string;
  objectKey: string;
  mimeType: string;
  caption: string;
  page?: number;
  slide?: number;
  representation: 'original_image';
}

export interface ResolvedSource {
  images?: SourceImage[];
  excerpt?: string;
  title: string;
  version: number;
  storageKey: string;
  mimeType: string;
  location:
    | { kind: 'pdf'; page: number; continuationPages?: number[] }
    | { kind: 'slide'; slide: number }
    | { kind: 'sheet'; sheet: string; cellRange?: string }
    | { kind: 'web-snapshot'; anchor: string }
    | { kind: 'original' };
}

export interface AnswerCitation {
  documentVersion?: number;
  sourceReference?: SourceReference;
  sourceId: string;
  documentId: string;
  chunkId?: string;
  chunkIndex?: number;
  title: string;
  score: number;
  sourceType: AnswerSourceType;
  quotes?: string[];
  contentRange?: AnswerContentRange;
}

export interface AnswerContext {
  sourceId: string;
  documentId: string;
  chunkId?: string;
  title: string;
  content?: string;
  score: number;
  sourceType: AnswerSourceType;
  contentRange?: AnswerContentRange;
}

export interface AnswerResult {
  feedbackReceipt?: string;
  question: string;
  status:
    | 'answered'
    | 'partial'
    | 'clarification'
    | 'updating'
    | 'insufficient'
    | 'conflict';
  decision?: {
    requirements: string[];
    missing: string[];
    stopReason: string;
    retrievalRounds: number;
  };
  conflicts?: Array<{
    requirement: string;
    sourceId: string;
    title: string;
    documentId: string;
    sourceReference?: SourceReference;
    quote: string;
  }>;
  answer: string;
  citations: AnswerCitation[];
  contexts: AnswerContext[];
}

export interface ListDocumentsQuery {
  keyword?: string;
  status?: DocumentStatus;
  category?: string;
  page?: number;
  pageSize?: number;
}

export interface SearchDocumentItem {
  id: string;
  title: string;
  fileName?: string;
  category?: string | null;
  team?: string | null;
  tags?: string[];
  version?: number;
  score: number | null;
  highlights?: Record<string, string[]>;
}

export interface SearchDocumentResult {
  items: SearchDocumentItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface HybridSearchItem {
  documentVersion?: number;
  sourceReference?: SourceReference;
  documentId: string;
  chunkId?: string;
  chunkIndex?: number;
  title: string;
  content?: string;
  category: string | null;
  team: string | null;
  tags: string[];
  score: number;
  keywordScore: number | null;
  semanticScore: number | null;
  sources?: AnswerSourceType[];
  rerankScore: number;
}

export interface HybridSearchResult {
  query: string;
  topK: number;
  items: HybridSearchItem[];
}

export interface GraphSearchEntity {
  key: string;
  name: string;
  type: string;
}

export interface GraphSearchRelation {
  key: string;
  type: string;
  documentId: string;
  chunkId: string;
  source?: { quote: string; reference: SourceReference };
}

export interface GraphSearchPath {
  seed: GraphSearchEntity;
  entities: GraphSearchEntity[];
  relations: GraphSearchRelation[];
}

export interface GraphSearchResult {
  query: string;
  maxHops: number;
  items: GraphSearchPath[];
}

export interface GraphRouteRequest {
  fromId: string;
  toId: string;
  kind: 'forwards-to' | 'archives-to';
}

export interface GraphRouteResult extends GraphRouteRequest {
  hops: Array<{
    fromId: string;
    toId: string;
    quote: string;
    documentId: string;
    title: string;
    sourceReference: SourceReference;
    support: { quote: string; sourceReference: SourceReference };
  }>;
}

export interface SemanticSearchItem {
  sourceReference?: SourceReference;
  chunkId: string;
  documentId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  score: number | null;
  document?: {
    title: string;
    category: string | null;
    team: string | null;
    tags: string[];
  };
}

export interface SemanticSearchResult {
  query: string;
  topK: number;
  items: SemanticSearchItem[];
}

const BASE = '/api/v1';

export async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const token = authStorage.getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const workspace = authStorage.getUser()?.workspace?.id;
  if (
    workspace &&
    !headers.has('X-Workspace-Id') &&
    path !== '/auth/login' &&
    !path.startsWith('/workspaces')
  )
    headers.set('X-Workspace-Id', workspace);
  return requestJson<T>(
    `${BASE}${path}`,
    { cache: 'no-store', ...init, headers },
    () => {
      if (authStorage.getToken() === token) authStorage.clear();
    },
  );
}

const httpDocumentsApi = {
  list(query: ListDocumentsQuery = {}): Promise<DocumentListResult> {
    const params = new URLSearchParams();
    if (query.keyword) params.set('keyword', query.keyword);
    if (query.status) params.set('status', query.status);
    if (query.category) params.set('category', query.category);
    params.set('page', String(query.page ?? 1));
    params.set('pageSize', String(query.pageSize ?? 20));
    return request(`/documents?${params.toString()}`);
  },

  detail(id: string): Promise<DocumentDetail> {
    return request(`/documents/${id}`);
  },

  create(
    file: File,
    meta: {
      title?: string;
      category?: string;
      team?: string;
      tags?: string[];
      visibility?: string;
    },
  ): Promise<DocumentDetail> {
    const form = new FormData();
    form.append('file', file);
    if (meta.title) form.append('title', meta.title);
    if (meta.category) form.append('category', meta.category);
    if (meta.team) form.append('team', meta.team);
    if (meta.tags?.length) form.append('tags', meta.tags.join(','));
    if (meta.visibility) form.append('visibility', meta.visibility);
    return request('/documents', { method: 'POST', body: form });
  },

  update(
    id: string,
    meta: {
      title?: string;
      category?: string;
      team?: string;
      tags?: string[];
      visibility?: string;
    },
  ): Promise<DocumentDetail> {
    const body: Record<string, string> = {};
    if (meta.title !== undefined) body.title = meta.title;
    if (meta.category !== undefined) body.category = meta.category;
    if (meta.team !== undefined) body.team = meta.team;
    if (meta.tags !== undefined) body.tags = meta.tags.join(',');
    if (meta.visibility !== undefined) body.visibility = meta.visibility;
    return request(`/documents/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  updateContent(id: string, markdown: string): Promise<DocumentDetail> {
    return request(`/documents/${id}/content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown }),
    });
  },

  submitReview(id: string): Promise<DocumentDetail> {
    return request(`/documents/${id}/submit-review`, { method: 'POST' });
  },

  review(
    id: string,
    approved: boolean,
    reason?: string,
  ): Promise<DocumentDetail> {
    return request(`/documents/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved, ...(reason ? { reason } : {}) }),
    });
  },

  remove(id: string): Promise<void> {
    return request(`/documents/${id}`, { method: 'DELETE' });
  },
};

// Mock 模式（?mock=1 开启）下使用内存数据源，便于无后端环境演示。
import { isMockEnabled, mockDocumentsApi, mockGraphApi } from './mock-api';

function activeDocumentsApi() {
  return isMockEnabled() ? mockDocumentsApi : httpDocumentsApi;
}

export const documentsApi = {
  resolveSource(
    id: string,
    query: string,
    signal: AbortSignal,
  ): Promise<ResolvedSource> {
    return request(`/documents/${encodeURIComponent(id)}/source${query}`, {
      signal,
    });
  },
  async importWeb(url: string): Promise<{ id: string }> {
    const result = await request<{ id: string }>('/documents/import-web', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    if (!result || typeof result.id !== 'string' || !result.id.trim())
      throw createApiError('INVALID_RESPONSE', { kind: 'response' });
    return result;
  },
  evidence(id: string, offset = 0, taskId?: string): Promise<EvidencePage> {
    const query = new URLSearchParams({
      offset: String(offset),
      limit: '20',
    });
    if (taskId) query.set('draftTaskId', taskId);
    return request(`/documents/${id}/evidence?${query}`);
  },
  draft(id: string, taskId: string): Promise<ParseDraft> {
    return request(`/documents/${id}/parse-drafts/${taskId}`);
  },
  reviewParse(
    id: string,
    taskId: string,
    accept: boolean,
    acknowledgeIssues: boolean,
    note: string,
    tableCorrectionIds?: string[],
  ): Promise<{ accepted: boolean }> {
    return request(`/documents/${id}/parse-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId,
        accept,
        acknowledgeIssues,
        note,
        tableCorrectionIds,
      }),
    });
  },
  resourceAccess(
    key: string,
  ): Promise<{ url: string; expiresInSeconds: number }> {
    return request(`/storage/access?key=${encodeURIComponent(key)}`);
  },
  reparse(id: string): Promise<{ queued: boolean; taskId: string }> {
    return request(`/documents/${id}/reparse`, { method: 'POST' });
  },
  cancelParse(id: string): Promise<void> {
    return request(`/documents/${id}/parse-cancel`, { method: 'POST' });
  },
  list(query?: ListDocumentsQuery): Promise<DocumentListResult> {
    return activeDocumentsApi().list(query);
  },

  detail(id: string): Promise<DocumentDetail> {
    return activeDocumentsApi().detail(id);
  },

  async create(
    file: File,
    meta: {
      title?: string;
      category?: string;
      team?: string;
      tags?: string[];
      visibility?: string;
    },
  ): Promise<DocumentDetail> {
    const error = validateUploadFile(file);
    if (error) throw error;
    const document = await activeDocumentsApi().create(file, meta);
    if (!document || typeof document.id !== 'string' || !document.id.trim())
      throw createApiError('INVALID_RESPONSE', { kind: 'response' });
    return document;
  },

  update(
    id: string,
    meta: {
      title?: string;
      category?: string;
      team?: string;
      tags?: string[];
      visibility?: string;
    },
  ): Promise<DocumentDetail> {
    return activeDocumentsApi().update(id, meta);
  },

  updateContent(id: string, markdown: string): Promise<DocumentDetail> {
    return activeDocumentsApi().updateContent(id, markdown);
  },

  submitReview(id: string): Promise<DocumentDetail> {
    return activeDocumentsApi().submitReview(id);
  },

  review(
    id: string,
    approved: boolean,
    reason?: string,
  ): Promise<DocumentDetail> {
    return activeDocumentsApi().review(id, approved, reason);
  },

  remove(id: string): Promise<void> {
    return activeDocumentsApi().remove(id);
  },
};

export const authApi = {
  async login(username: string, password: string) {
    const auth = await request<{ accessToken: string; user: AuthUser }>(
      '/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      },
    );
    authStorage.set(auth);
    return auth;
  },
  me(signal?: AbortSignal, workspace?: string) {
    return request<AuthUser>('/auth/me', {
      signal,
      cache: 'no-store',
      headers: workspace ? { 'X-Workspace-Id': workspace } : undefined,
    });
  },
  logout() {
    authStorage.clear();
  },
};

export const workspaceApi = {
  list(signal?: AbortSignal) {
    return request<Workspace[]>('/workspaces', { signal, cache: 'no-store' });
  },
  organizations(signal?: AbortSignal) {
    return request<{ id: string; name: string }[]>(
      '/workspaces/organizations',
      { signal, cache: 'no-store' },
    );
  },
  createOrganization(name: string, administrator: string) {
    return request<{ id: string; name: string }>('/workspaces/organizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, administrator }),
    });
  },
};

export interface EvaluationFileSummary {
  name: string;
  editable: boolean;
}

export interface EvaluationFile extends EvaluationFileSummary {
  content: string;
  revision: number;
  updatedAt: string | null;
}

export const evaluationApi = {
  files(signal: AbortSignal) {
    return request<EvaluationFileSummary[]>('/evaluation/files', { signal });
  },
  read(name: string, signal: AbortSignal) {
    return request<EvaluationFile>(
      `/evaluation/files/${encodeURIComponent(name)}`,
      { signal },
    );
  },
  save(name: string, revision: number, content: string) {
    return request<EvaluationFile>(
      `/evaluation/files/${encodeURIComponent(name)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, content }),
      },
    );
  },
};

export interface OrganizationMember extends AuthUser {
  active: boolean;
  superAdmin: boolean;
  evaluationMaintainer: boolean;
}

export interface OrganizationTeam {
  name: string;
}

export type MemberAccessChanges = Partial<
  Pick<OrganizationMember, 'role' | 'team' | 'evaluationMaintainer'>
>;

type NewMember = Pick<
  OrganizationMember,
  'username' | 'displayName' | 'role'
> & {
  team?: string;
  password: string;
};

export const organizationApi = {
  teams(signal: AbortSignal) {
    return request<OrganizationTeam[]>('/organization/teams', { signal });
  },
  members(signal: AbortSignal) {
    return request<OrganizationMember[]>('/organization/members', { signal });
  },
  createTeam(name: string) {
    return request<OrganizationTeam>('/organization/teams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  },
  updateMember(id: string, changes: MemberAccessChanges) {
    return request<OrganizationMember>(
      `/organization/members/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      },
    );
  },
  addMember(username: string) {
    return request<OrganizationMember>('/organization/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
    });
  },
  removeMember(id: string) {
    return request<void>(`/organization/members/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  createMember(input: NewMember) {
    return request<Pick<OrganizationMember, 'id'>>('/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  },
};

export const answerApi = {
  answer(question: string, topK: number): Promise<AnswerResult> {
    return request('/rag/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, topK }),
    });
  },
};

export type FeedbackCategory =
  'answer_wrong' | 'citation_wrong' | 'missing_material';
export type FeedbackStatus =
  'needs_diagnosis' | 'needs_verification' | 'verified' | 'regression';
export type FeedbackCause =
  'materials' | 'ingestion' | 'retrieval' | 'generation' | 'unknown';
export interface FeedbackSource {
  sourceId: string;
  documentId: string;
  sourceReference: SourceReference;
}
export interface FeedbackCase {
  id: string;
  requestId: string;
  sourceId: string;
  category: FeedbackCategory;
  question: string;
  topK: number;
  note: string;
  sources: FeedbackSource[];
  createdAt: string;
  regressionAddedAt: string | null;
  revision: number;
  cause: FeedbackCause | null;
  repair: string | null;
  diagnosedAt: string | null;
  recheckRequestId: string | null;
  recheckSources: FeedbackSource[] | null;
  verificationNote: string | null;
  verifiedAt: string | null;
}

export interface RegressionEvidenceInput {
  revision: number;
  slug: string;
  question: string;
  currentExcerpt: string;
  quote: string;
  expectedAnswer: string;
}

export interface RegressionCaseExportInput extends RegressionEvidenceInput {
  previousExcerpt: string;
  visibility: 'PUBLIC' | 'TEAM';
}

function sendFeedback<T>(path: string, payload: object): Promise<T> {
  return request(`/answer-feedback${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export const answerFeedbackApi = {
  create(input: {
    receipt: string;
    question: string;
    category: FeedbackCategory;
    sourceId?: string;
    note: string;
  }) {
    return sendFeedback<{ id: string }>('', input);
  },
  addRegressionCase(input: { receipt: string; question: string }) {
    return sendFeedback<{ id: string }>('/regression', input);
  },
  exportRegressionCase(id: string, input: RegressionCaseExportInput) {
    return sendFeedback<unknown>(
      `/${encodeURIComponent(id)}/regression-case`,
      input,
    );
  },
  exportPermissionRegression(id: string, input: RegressionEvidenceInput) {
    return sendFeedback<unknown>(
      `/${encodeURIComponent(id)}/permission-regression`,
      input,
    );
  },
  list(
    query: { offset: number; status?: FeedbackStatus },
    signal: AbortSignal,
  ): Promise<{ items: FeedbackCase[]; hasMore: boolean }> {
    const params = new URLSearchParams({ offset: String(query.offset) });
    if (query.status) params.set('status', query.status);
    return request(`/answer-feedback?${params}`, { signal });
  },
  diagnose(
    id: string,
    input: { revision: number; cause: FeedbackCause; repair: string },
  ) {
    return sendFeedback<FeedbackCase>(
      `/${encodeURIComponent(id)}/diagnosis`,
      input,
    );
  },
  verify(
    id: string,
    input: { revision: number; receipt: string; note: string },
  ) {
    return sendFeedback<FeedbackCase>(
      `/${encodeURIComponent(id)}/verification`,
      input,
    );
  },
};

export interface WikiCitation {
  documentId: string;
  reference: SourceReference;
}

export type WikiDraftSection = Omit<WikiSectionEdit, 'sectionId'> & {
  citations: WikiCitation[];
};

export interface WikiPageSummary {
  id: string;
  revision: number;
  title: string;
  publishedAt: string | null;
}

export interface WikiRevision extends Omit<WikiPageSummary, 'id'> {
  inputSources: WikiCitation[];
  sections: Array<WikiSectionEdit & { citations: WikiCitation[] }>;
}

export interface WikiSectionEdit {
  sectionId?: number;
  heading: string;
  text: string;
  citations?: WikiCitation[];
}

export interface WikiPage extends WikiRevision {
  id: string;
  status: 'draft' | 'published';
  stateVersion?: number;
  hasDraft?: boolean;
  relatedPages?: WikiBookSummary[];
}

export interface WikiLinkChanges {
  addRelatedPageIds: string[];
  removeRelatedPageIds: string[];
}

export interface WikiOwner {
  stateVersion: number;
  username: string;
  displayName: string;
  active: boolean;
}

export interface WikiRebuildContext {
  stateVersion: number;
  hasDraft: boolean;
}

export interface WikiSourceReviewCursor {
  pageId: string;
  revision: number;
}

export interface WikiSourceReview extends WikiSourceReviewCursor {
  view: 'draft' | 'published';
  reasons: ('deleted' | 'unpublished' | 'revision_changed' | 'index_changed')[];
  fingerprint: string;
}

export interface WikiSourceReviewPage {
  items: WikiSourceReview[];
  next: WikiSourceReviewCursor | null;
}

const wikiSourceReviewPath = '/wiki/source-reviews';

export const wikiSourceReviewsApi = {
  list(before?: WikiSourceReviewCursor, signal?: AbortSignal) {
    const query = before
      ? `?${new URLSearchParams({ before: before.pageId, revision: String(before.revision) })}`
      : '';
    return request<WikiSourceReviewPage>(`${wikiSourceReviewPath}${query}`, {
      signal,
    });
  },
  acknowledge(
    { pageId, revision, fingerprint }: WikiSourceReview,
    signal?: AbortSignal,
  ) {
    return request<{ status: 'acknowledged' }>(
      `${wikiSourceReviewPath}/${encodeURIComponent(pageId)}/acknowledge`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, fingerprint }),
        signal,
      },
    );
  },
};

export interface WikiReviewSchedule {
  dueOn: string | null;
  scheduleVersion: number;
  reviewedRevision: number | null;
  reviewedAt: string | null;
}

export interface WikiReviewVersion {
  stateVersion: number;
  scheduleVersion: number;
}

export interface WikiReviewScheduleContext
  extends WikiReviewSchedule, WikiReviewVersion {
  revision: number;
  today: string;
}

export interface WikiDueReviewCursor {
  pageId: string;
  dueOn: string;
}

export interface WikiDueReviewPage {
  items: Array<WikiDueReviewCursor & { revision: number; title: string }>;
  next: WikiDueReviewCursor | null;
  today: string;
}

const wikiReviewSchedulePath = '/wiki/review-schedules';

function changeWikiSchedule(
  id: string,
  action: 'schedule' | 'complete',
  input: WikiReviewVersion & { dueOn?: string | null },
  signal?: AbortSignal,
) {
  return request<WikiReviewSchedule>(
    `${wikiReviewSchedulePath}/${encodeURIComponent(id)}/${action}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    },
  );
}

export const wikiReviewSchedulesApi = {
  reminder(signal?: AbortSignal) {
    return request<{ due: boolean }>(`${wikiReviewSchedulePath}/reminder`, {
      signal,
    });
  },
  list(after?: WikiDueReviewCursor, signal?: AbortSignal) {
    const query = after
      ? `?${new URLSearchParams({ afterId: after.pageId, afterDate: after.dueOn })}`
      : '';
    return request<WikiDueReviewPage>(`${wikiReviewSchedulePath}${query}`, {
      signal,
    });
  },
  get(id: string, signal?: AbortSignal) {
    return request<WikiReviewScheduleContext>(
      `${wikiReviewSchedulePath}/${encodeURIComponent(id)}`,
      { signal },
    );
  },
  save(
    id: string,
    input: WikiReviewVersion & { dueOn: string | null },
    signal?: AbortSignal,
  ) {
    return changeWikiSchedule(id, 'schedule', input, signal);
  },
  complete(id: string, input: WikiReviewVersion, signal?: AbortSignal) {
    return changeWikiSchedule(id, 'complete', input, signal);
  },
};

export interface WikiHistory {
  items: Array<
    Omit<WikiPageSummary, 'id'> & {
      status: WikiPage['status'] | 'archived';
      restoredFrom: number | null;
    }
  >;
  next: number | null;
  stateVersion: number;
  hasDraft: boolean;
  hasPublication: boolean;
}

export type WikiView = WikiPage['status'] | 'default';

export interface WikiBookSummary {
  id: string;
  title: string;
}

export interface WikiBookContents extends WikiBookSummary {
  pages: WikiBookSummary[];
}

export interface WikiBook extends WikiBookContents {
  description: string;
}

export interface WikiBookHit {
  pageId: string;
  title: string;
  section: { position: number; sectionId?: number; heading: string } | null;
  excerpt: string;
}

export type WikiBookContext =
  | { book: null }
  | {
      book: WikiBookContents;
      previous: WikiBookSummary | null;
      next: WikiBookSummary | null;
    };

export interface WikiBookDraft {
  title: string;
  description: string;
  pageIds: string[];
}

export interface WikiManagedBook extends WikiBookSummary {
  description: string;
  structureVersion: number;
  entries: Array<{ id: string; title: string | null }>;
}

function wikiBooksPath(id: string) {
  return `/wiki/books/${encodeURIComponent(id)}`;
}

export const wikiBooksApi = {
  list(before?: string, signal?: AbortSignal) {
    return listWikiBooks('/wiki/books', before, signal);
  },
  listManaged(before?: string, signal?: AbortSignal) {
    return listWikiBooks('/wiki/books/manage', before, signal);
  },
  get(id: string, signal?: AbortSignal) {
    return request<WikiBook>(wikiBooksPath(id), { signal });
  },
  search(id: string, q: string, signal?: AbortSignal) {
    return request<{ items: WikiBookHit[] }>(
      `${wikiBooksPath(id)}/search?${new URLSearchParams({ q })}`,
      { signal },
    );
  },
  containing(id: string, signal?: AbortSignal) {
    return request<WikiBookContext>(
      `/wiki/books/containing/${encodeURIComponent(id)}`,
      { signal },
    );
  },
  manage(id: string, signal?: AbortSignal) {
    return request<WikiManagedBook>(`${wikiBooksPath(id)}/manage`, { signal });
  },
  save(
    input: WikiBookDraft,
    existing?: { id: string; structureVersion: number },
  ) {
    return request<{ id: string; structureVersion: number }>(
      existing ? wikiBooksPath(existing.id) : '/wiki/books',
      {
        method: existing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          existing
            ? { ...input, structureVersion: existing.structureVersion }
            : input,
        ),
      },
    );
  },
};

function listWikiBooks(path: string, before?: string, signal?: AbortSignal) {
  const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
  return request<{ items: WikiBookSummary[]; next: string | null }>(
    `${path}${suffix}`,
    { signal },
  );
}

function wikiPath(id: string) {
  return `/wiki/pages/${encodeURIComponent(id)}`;
}

function wikiChange<Status extends string>(
  id: string,
  action: string,
  body: object,
) {
  return request<{ id: string; status: Status }>(`${wikiPath(id)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const wikiApi = {
  list(
    status: WikiPage['status'],
    before?: string,
    signal?: AbortSignal,
    scope?: 'unfiled',
  ) {
    const params = new URLSearchParams({ status });
    if (before) params.set('before', before);
    if (scope) params.set('scope', scope);
    return request<{ items: WikiPageSummary[]; next: string | null }>(
      `/wiki/pages?${params}`,
      { signal },
    );
  },
  get(id: string, view: WikiView, signal?: AbortSignal) {
    return request<WikiPage>(`${wikiPath(id)}?view=${view}`, { signal });
  },
  ownership(id: string, signal?: AbortSignal) {
    return request<WikiOwner>(`${wikiPath(id)}/ownership`, { signal });
  },
  transferOwnership(id: string, stateVersion: number, username: string) {
    return request<{ status: 'transferred'; stateVersion: number }>(
      `${wikiPath(id)}/ownership`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stateVersion, username }),
      },
    );
  },
  createDraft(
    title: string,
    sections: WikiDraftSection[],
    signal?: AbortSignal,
  ) {
    return request<{ id: string; status: 'draft' }>('/wiki/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, sections }),
      signal,
    });
  },
  generate(title: string, sources: WikiCitation[], signal?: AbortSignal) {
    return request<{ id: string; status: 'draft' }>('/wiki/pages/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, sources }),
      signal,
    });
  },
  history(id: string, before?: number, signal?: AbortSignal) {
    const suffix = before === undefined ? '' : `?before=${before}`;
    return request<WikiHistory>(`${wikiPath(id)}/versions${suffix}`, {
      signal,
    });
  },
  rebuildContext(id: string, signal?: AbortSignal) {
    return request<WikiRebuildContext>(`${wikiPath(id)}/rebuild`, { signal });
  },
  rebuild(
    id: string,
    input: {
      title: string;
      sources: WikiCitation[];
      stateVersion: number;
      replaceDraft: boolean;
    },
    signal?: AbortSignal,
  ) {
    return request<{ id: string; status: 'draft' }>(`${wikiPath(id)}/rebuild`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    });
  },
  revision(id: string, revision: number, signal?: AbortSignal) {
    return request<WikiRevision>(`${wikiPath(id)}/versions/${revision}`, {
      signal,
    });
  },
  edit(
    id: string,
    stateVersion: number,
    title: string,
    sections: WikiSectionEdit[],
    links?: WikiLinkChanges,
  ) {
    return wikiChange<'draft'>(id, 'edit', {
      stateVersion,
      title,
      sections,
      ...links,
    });
  },
  publish(id: string, stateVersion: number) {
    return wikiChange<'published'>(id, 'publish', { stateVersion });
  },
  withdraw(id: string, stateVersion: number) {
    return wikiChange<'withdrawn'>(id, 'withdraw', { stateVersion });
  },
  restore(id: string, stateVersion: number, revision: number) {
    return wikiChange<'draft'>(id, 'restore', { stateVersion, revision });
  },
};

export type SearchMode = 'hybrid' | 'keyword' | 'semantic';

export const searchApi = {
  documents(query: string, pageSize = 20): Promise<SearchDocumentResult> {
    const params = new URLSearchParams({
      keyword: query,
      page: '1',
      pageSize: String(pageSize),
    });
    return request(`/search/documents?${params.toString()}`);
  },

  hybrid(
    query: string,
    topK: number,
    signal?: AbortSignal,
  ): Promise<HybridSearchResult> {
    return request('/search/hybrid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, topK }),
      signal,
    });
  },

  semantic(query: string, topK: number): Promise<SemanticSearchResult> {
    return request('/search/semantic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, topK }),
    });
  },
};

const httpGraphApi = {
  search(
    query: string,
    maxHops: number,
    limit: number,
  ): Promise<GraphSearchResult> {
    const params = new URLSearchParams({
      query,
      maxHops: String(maxHops),
      limit: String(limit),
    });
    return request(`/graph/search?${params.toString()}`);
  },
};

export const graphApi = {
  async lookupRoute(
    { fromId, toId, kind }: GraphRouteRequest,
    signal: AbortSignal,
  ): Promise<GraphRouteResult> {
    const params = new URLSearchParams({ fromId, toId, kind });
    const result = await request<GraphRouteResult>(`/graph/route?${params}`, {
      signal,
    });
    if (
      !Array.isArray(result?.hops) ||
      result.hops.some(
        (hop) =>
          typeof hop?.support?.quote !== 'string' ||
          !hop.support.sourceReference ||
          !hop.sourceReference,
      )
    )
      throw createApiError('INVALID_RESPONSE', { kind: 'response' });
    return result;
  },
  search(
    query: string,
    maxHops: number,
    limit: number,
  ): Promise<GraphSearchResult> {
    return (isMockEnabled() ? mockGraphApi : httpGraphApi).search(
      query,
      maxHops,
      limit,
    );
  },
};
