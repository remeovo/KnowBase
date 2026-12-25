import { useEffect, useRef } from 'react';
import { BookOpen, ChevronRight, FileText } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { WikiRelatedPages } from '@/components/wiki-related-pages';
import type { WikiPage } from '@/lib/api';
import { sourceHref } from '@/lib/source-href';
import {
  wikiLibraryPageHref,
  wikiChapterAnchor,
  wikiReadingHref,
  wikiStudioHref,
} from '@/lib/wiki-navigation';

const chapterNumber = (index: number) => String(index + 1).padStart(2, '0');
const bookTypeface = {
  fontFamily: '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif',
};

export function WikiBookChapters({ book }: { book: WikiPage }) {
  const { hash, pathname } = useLocation();
  const chapterHref =
    pathname === '/wiki' ? wikiLibraryPageHref : wikiReadingHref;
  return (
    <ol
      aria-label="本册章节"
      className="mb-2 ml-3 mt-1 space-y-0.5 border-l border-border pl-2"
    >
      {book.sections.map(({ heading, sectionId }, index) => {
        const anchor = wikiChapterAnchor(sectionId ?? index + 1);
        return (
          <li key={anchor}>
            <Link
              to={chapterHref(book.id, anchor)}
              aria-current={hash === `#${anchor}` ? 'location' : undefined}
              className="flex min-h-8 items-baseline gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=location]:text-primary"
            >
              <span aria-hidden="true" className="shrink-0 tabular-nums">
                {chapterNumber(index)}
              </span>
              <span className="min-w-0 break-words">{heading}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

export function WikiBookArticle({ book }: { book: WikiPage }) {
  const { hash, pathname, search } = useLocation();
  const title = useRef<HTMLHeadingElement>(null);
  const chapters = useRef<Array<HTMLElement | null>>([]);
  const chosenBook = new URLSearchParams(search).get('book');
  const hasMissingChapter =
    /^#wiki-chapter-\d+$/u.test(hash) &&
    !book.sections.some(
      ({ sectionId }, index) =>
        `#${wikiChapterAnchor(sectionId ?? index + 1)}` === hash,
    );

  useEffect(() => {
    const target = chapters.current.find(
      (chapter) => chapter && `#${chapter.id}` === hash,
    );
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'start' });
    } else if (chosenBook || pathname.startsWith('/wiki/pages/')) {
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [hash, pathname, chosenBook, book.id, book.revision]);

  return (
    <div className="min-w-0 px-5 py-6 sm:px-8 sm:py-8 xl:px-10">
      <header className="mx-auto max-w-[72ch] border-b border-border pb-6">
        <div className="flex flex-wrap justify-between gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <BookOpen aria-hidden="true" size={14} /> 阅读版 · 第{' '}
            {book.revision} 版
          </span>
          {book.stateVersion !== undefined && (
            <Link
              className="rounded text-primary underline-offset-4 hover:underline"
              to={wikiStudioHref(
                book.id,
                book.hasDraft ? 'draft' : 'published',
              )}
            >
              编辑与版本管理{' '}
              <ChevronRight aria-hidden="true" className="inline" size={13} />
            </Link>
          )}
        </div>
        <h1
          ref={title}
          tabIndex={-1}
          style={bookTypeface}
          className="mt-4 break-words text-3xl font-semibold leading-tight outline-none sm:text-4xl"
        >
          {book.title}
        </h1>
        {hasMissingChapter && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            原链接指向的小节不在当前版本中，已打开同一知识页。
          </p>
        )}
      </header>

      <article className="mx-auto mt-6 max-w-[72ch] divide-y divide-border">
        {book.sections.map(({ heading, text, citations, sectionId }, index) => {
          const anchor = wikiChapterAnchor(sectionId ?? index + 1);
          return (
            <section
              key={anchor}
              id={anchor}
              ref={(element) => {
                chapters.current[index] = element;
              }}
              tabIndex={-1}
              aria-labelledby={`${anchor}-heading`}
              className="scroll-mt-5 py-6 first:pt-0 last:pb-0 focus:outline-none"
            >
              <h2
                id={`${anchor}-heading`}
                className="flex items-baseline gap-3 break-words text-xl font-semibold"
                style={bookTypeface}
              >
                <span
                  aria-hidden="true"
                  className="shrink-0 font-sans text-xs font-medium tabular-nums text-primary"
                >
                  {chapterNumber(index)}
                </span>
                <span className="min-w-0">{heading}</span>
              </h2>
              <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-8">
                {text}
              </p>
              <ul
                aria-label="本章参考原文"
                className="mt-3 flex flex-wrap gap-x-4 gap-y-1"
              >
                {citations.map(({ documentId, reference }, cite) => (
                  <li key={cite}>
                    <Link
                      to={sourceHref(documentId, undefined, reference)}
                      target="_blank"
                      rel="noopener"
                      className="inline-flex min-h-8 items-center gap-1.5 rounded text-xs text-primary underline-offset-4 hover:underline"
                    >
                      <FileText size={13} aria-hidden="true" /> 查看原文{' '}
                      {cite + 1}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </article>
      {Boolean(book.relatedPages?.length) && (
        <div className="mx-auto mt-6 max-w-[72ch] border-t border-border pt-4">
          <WikiRelatedPages pages={book.relatedPages} />
        </div>
      )}
    </div>
  );
}
