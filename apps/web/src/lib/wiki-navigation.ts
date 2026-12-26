export function wikiReadingHref(id: string, anchor?: string) {
  return `/wiki/pages/${encodeURIComponent(id)}${anchor ? `#${anchor}` : ''}`;
}

export function wikiBookHref(id: string) {
  return `/wiki/books/${encodeURIComponent(id)}`;
}

export const wikiBookSearchAnchor = 'wiki-book-search';

export function wikiBookSearchHref(id: string) {
  return `${wikiBookHref(id)}#${wikiBookSearchAnchor}`;
}

export function wikiChapterAnchor(sectionId: number) {
  return `wiki-chapter-${sectionId}`;
}

export function wikiLibraryPageHref(id: string, anchor?: string) {
  return `/wiki?book=${encodeURIComponent(id)}${anchor ? `#${anchor}` : ''}`;
}

export function wikiStudioHref(id: string, view?: 'draft' | 'published') {
  return `/wiki/studio/${encodeURIComponent(id)}${view ? `?view=${view}` : ''}`;
}

export function wikiRebuildHref(id: string) {
  return `${wikiStudioHref(id)}/rebuild`;
}

export const wikiDueReviewsHref = '/wiki/studio/review-schedules';

export function wikiReviewScheduleHref(id: string) {
  return `${wikiStudioHref(id)}/review-schedule`;
}
