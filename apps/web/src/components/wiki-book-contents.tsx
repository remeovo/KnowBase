import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BookOpen } from 'lucide-react';
import { WikiBookChapters } from '@/components/wiki-book-article';
import type {
  WikiBookContents as Contents,
  WikiBookContext,
  WikiPage,
} from '@/lib/api';
import { wikiBookHref, wikiReadingHref } from '@/lib/wiki-navigation';

export function WikiBookContents({
  book,
  activePage,
}: {
  book: Contents;
  activePage?: WikiPage;
}) {
  return (
    <ol aria-label="手册篇目" className="divide-y divide-border">
      {book.pages.map(({ id, title }, index) => (
        <li key={id}>
          <Link
            to={wikiReadingHref(id)}
            aria-current={id === activePage?.id ? 'page' : undefined}
            className="flex min-h-10 items-baseline gap-2 rounded px-2 py-2 text-sm text-foreground hover:bg-muted aria-[current=page]:font-semibold aria-[current=page]:text-primary"
          >
            <span
              aria-hidden="true"
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <span className="min-w-0 break-words">{title}</span>
          </Link>
          {id === activePage?.id && <WikiBookChapters book={activePage} />}
        </li>
      ))}
    </ol>
  );
}

export function WikiBookDirectory({
  book,
  activePage,
}: {
  book: Contents;
  activePage: WikiPage;
}) {
  return (
    <div className="my-3 rounded-lg border border-border bg-card p-2">
      <Link
        to={wikiBookHref(book.id)}
        className="flex items-center gap-2 break-words px-2 py-2 text-sm font-semibold text-primary hover:underline"
      >
        <BookOpen size={15} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0">{book.title}</span>
      </Link>
      <WikiBookContents book={book} activePage={activePage} />
    </div>
  );
}

export function WikiBookNeighbors({
  context,
}: {
  context: Extract<WikiBookContext, { book: Contents }>;
}) {
  const { previous, next } = context;
  if (!previous && !next) return null;
  return (
    <nav
      aria-label="手册翻页"
      className="mx-5 mb-6 grid gap-2 border-t border-border pt-4 sm:mx-8 sm:grid-cols-2 xl:mx-10"
    >
      {previous && (
        <Link
          to={wikiReadingHref(previous.id)}
          className="flex min-w-0 items-center gap-3 rounded-lg p-3 text-sm hover:bg-muted"
        >
          <ArrowLeft
            size={16}
            className="shrink-0 text-primary"
            aria-hidden="true"
          />
          <span className="min-w-0 break-words">
            <span className="block text-xs text-muted-foreground">上一篇</span>
            {previous.title}
          </span>
        </Link>
      )}
      {next && (
        <Link
          to={wikiReadingHref(next.id)}
          className="flex min-w-0 items-center justify-end gap-3 rounded-lg p-3 text-right text-sm hover:bg-muted sm:col-start-2"
        >
          <span className="min-w-0 break-words">
            <span className="block text-xs text-muted-foreground">下一篇</span>
            {next.title}
          </span>
          <ArrowRight
            size={16}
            className="shrink-0 text-primary"
            aria-hidden="true"
          />
        </Link>
      )}
    </nav>
  );
}
