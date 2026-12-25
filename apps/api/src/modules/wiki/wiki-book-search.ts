import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import { WikiBookStore } from './wiki-book.store';
import { WikiPageStore, type WikiPage } from './wiki-page.store';
import { WikiSourcesService } from './wiki-sources.service';
import { wikiSectionId } from './wiki-section-order';

const maxResults = 12;
const snippetLength = 132;
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

type Match = { rank: number; sectionIndex: number };

function matchPage(page: WikiPage, terms: string[]): Match | undefined {
  const title = normalize(page.title);
  if (terms.every((term) => title.includes(term)))
    return { rank: 3, sectionIndex: -1 };
  let best: Match | undefined;
  for (const [sectionIndex, section] of page.sections.entries()) {
    const heading = normalize(section.heading);
    const body = normalize(section.text);
    const includes = (term: string) =>
      title.includes(term) || heading.includes(term);
    if (terms.every(includes)) return { rank: 2, sectionIndex };
    if (!best && terms.every((term) => includes(term) || body.includes(term)))
      best = { rank: 1, sectionIndex };
  }
  return best;
}

function snippet(text: string, terms: string[]) {
  const compact = text.replace(/\s+/gu, ' ').trim();
  const hits = terms
    .map((term) => compact.toLowerCase().indexOf(term))
    .filter((position) => position >= 0);
  const chars = Array.from(compact);
  const start = hits.length
    ? Math.max(0, Array.from(compact.slice(0, Math.min(...hits))).length - 30)
    : 0;
  return `${start ? '…' : ''}${chars.slice(start, start + snippetLength).join('')}${start + snippetLength < chars.length ? '…' : ''}`;
}

@Injectable()
export class WikiBookSearch {
  constructor(
    private readonly books: WikiBookStore,
    private readonly pages: WikiPageStore,
    private readonly sources: WikiSourcesService,
  ) {}

  async search(bookId: string, query: string, user: AuthUser) {
    const terms = [...new Set(normalize(query).split(/\s+/u).filter(Boolean))];
    const workspace = workspaceId(user);
    const book = await this.books.find(bookId, workspace);
    if (!book || !terms.length) return { items: [] };
    const matches = (await this.pages.publications(book.pageIds, workspace))
      .flatMap((page) => {
        const match = matchPage(page, terms);
        return match ? [{ page, ...match }] : [];
      })
      .sort((left, right) => right.rank - left.rank);

    const validated = [];
    const check = this.sources.visibilityCheck(user);
    for (const candidate of matches) {
      if (await check(candidate.page, candidate.page.inputSources))
        validated.push(candidate);
    }
    const current = await this.books.currentPublications(
      book.id,
      validated.map(({ page }) => page),
      workspace,
    );
    return {
      items: validated
        .filter(({ page }) => current.has(page.id))
        .slice(0, maxResults)
        .map(({ page, sectionIndex }) => {
          const section = page.sections[sectionIndex];
          return {
            pageId: page.id,
            title: page.title,
            section: section
              ? {
                  position: sectionIndex + 1,
                  sectionId: wikiSectionId(section, sectionIndex),
                  heading: section.heading,
                }
              : null,
            excerpt: snippet(
              section?.text ?? page.sections[0]?.text ?? '',
              terms,
            ),
          };
        }),
    };
  }
}
