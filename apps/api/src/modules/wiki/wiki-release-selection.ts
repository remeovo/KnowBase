export const maxWikiReleaseSelections = 20;

export interface WikiReleaseSelection {
  pageId: string;
  revision: number;
  stateVersion: number;
}

export interface WikiReleaseDraftMessage {
  type: 'WIKI_RELEASE_DRAFT';
  workspaceId: string;
  reviewerId: string;
  documentId: string;
  version: number;
  contentId: string;
  previousContentId: string;
  selection: WikiReleaseSelection;
}
