import { useEffect, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  PenLine,
  Search,
} from 'lucide-react';
import {
  Link,
  Navigate,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import {
  WikiBookArticle,
  WikiBookChapters,
} from '@/components/wiki-book-article';
import {
  WikiBookDirectory,
  WikiBookNeighbors,
} from '@/components/wiki-book-contents';
import {
  wikiApi,
  wikiBooksApi,
  type WikiBookContext,
  type WikiBookSummary,
  type WikiPage,
  type WikiPageSummary,
} from '@/lib/api';
import {
  httpError,
  requestFailure,
  type RequestFailureInfo,
} from '@/lib/api-error';
import { listUnfiledWikiPages, useWikiCatalog } from '@/lib/use-wiki-catalog';
import { useWikiActor } from '@/lib/use-wiki-actor';
import {
  wikiBookHref,
  wikiBookSearchHref,
  wikiLibraryPageHref,
  wikiReadingHref,
  wikiStudioHref,
} from '@/lib/wiki-navigation';

export function WikiLegacyLink() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  if (!id) return <Navigate to="/wiki" replace />;
  return (
    <Navigate
      to={
        params.get('view') === 'draft'
          ? wikiStudioHref(id, 'draft')
          : wikiReadingHref(id, hash.slice(1))
      }
      replace
    />
  );
}

export function WikiReadingPage() {
  const actor = useWikiActor();
  return <WikiLibrary key={actor.key} admin={actor.admin} />;
}

function WikiLibrary({ admin }: { admin: boolean }) {
  const [params] = useSearchParams();
  const { id: selectedPage } = useParams<{ id: string }>();
  const catalog = useWikiCatalog(listUnfiledWikiPages);
  const books = useWikiCatalog(wikiBooksApi.list);
  const id =
    selectedPage ||
    params.get('book') ||
    (!books.loading && !books.items.length ? catalog.items[0]?.id : undefined);
  return (
    <WikiLibrarySpread
      key={id}
      id={id}
      catalog={catalog}
      books={books}
      admin={admin}
    />
  );
}

function WikiLibrarySpread({
  id,
  catalog,
  books,
  admin,
}: {
  id?: string;
  catalog: ReturnType<typeof useWikiCatalog<WikiPageSummary>>;
  books: ReturnType<typeof useWikiCatalog<WikiBookSummary>>;
  admin: boolean;
}) {
  const { items, next, loading, failure, retry, loadMore, hide } = catalog;
  const { book, error, retry: retryBook } = useWikiPublication(id);
  const {
    context,
    error: contextError,
    retry: retryContext,
  } = useWikiBookContext(book?.id);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const visibleItems =
    error?.code === 'NOT_FOUND'
      ? items.filter((item) => item.id !== id)
      : items;
  useEffect(() => {
    if (
      id &&
      error?.code === 'NOT_FOUND' &&
      items.some((item) => item.id === id)
    )
      hide(id);
  }, [id, error, items, hide]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <BookOpen className="text-primary" size={21} aria-hidden="true" />
          <p className="text-lg font-semibold tracking-tight">知识手册</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {book && context?.book && (
            <Button asChild variant="outline" size="sm">
              <Link to={wikiBookSearchHref(context.book.id)}>
                <Search size={14} aria-hidden="true" /> 搜索本手册
              </Link>
            </Button>
          )}
          <Button asChild variant="ghost" size="sm">
            <Link to="/wiki/studio">
              <PenLine size={14} aria-hidden="true" /> 编辑工作台
            </Link>
          </Button>
        </div>
      </div>
      <div className="grid rounded-xl border border-border bg-card md:grid-cols-[minmax(11rem,22%)_minmax(0,1fr)]">
        <nav
          aria-label="手册目录"
          className="min-w-0 rounded-t-xl border-b border-border bg-muted/35 px-4 py-5 md:rounded-l-xl md:rounded-tr-none md:border-b-0 md:border-r"
        >
          <Button
            size="sm"
            variant="ghost"
            className="w-full justify-between md:hidden"
            aria-expanded={catalogOpen}
            aria-controls="wiki-reader-contents"
            onClick={() => setCatalogOpen((open) => !open)}
          >
            手册目录 <ChevronDown size={15} aria-hidden="true" />
          </Button>
          <div
            id="wiki-reader-contents"
            className={
              catalogOpen
                ? 'md:sticky md:top-5'
                : 'hidden md:sticky md:top-5 md:block'
            }
          >
            <h2 className="hidden px-2 text-xs font-semibold text-muted-foreground md:block">
              手册目录
            </h2>
            {book && context?.book && (
              <WikiBookDirectory book={context.book} activePage={book} />
            )}
            {books.items.length > 0 && (
              <ul className="my-2 space-y-1">
                {books.items
                  .filter((item) => item.id !== context?.book?.id)
                  .map((item) => (
                    <li key={item.id}>
                      <Link
                        to={wikiBookHref(item.id)}
                        className="block break-words rounded px-2 py-2 text-sm text-primary hover:bg-muted"
                      >
                        {item.title}
                      </Link>
                    </li>
                  ))}
              </ul>
            )}
            {books.failure && (
              <RequestFailure
                title="无法读取手册目录"
                failure={books.failure}
                onRetry={books.retry}
                onRefresh={books.retry}
              />
            )}
            {books.next && !books.failure && (
              <Button
                size="sm"
                variant="ghost"
                disabled={books.loading}
                onClick={books.loadMore}
              >
                更多手册
              </Button>
            )}
            {visibleItems.length > 0 && books.items.length > 0 && (
              <p className="mt-3 px-2 text-xs font-semibold text-muted-foreground">
                独立知识页
              </p>
            )}
            {visibleItems.length > 0 && (
              <ul className="mt-3 space-y-1">
                {visibleItems.map((item) => (
                  <li key={item.id}>
                    <Link
                      to={wikiLibraryPageHref(item.id)}
                      aria-current={item.id === id ? 'page' : undefined}
                      className="flex min-h-9 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-primary/10 aria-[current=page]:font-medium aria-[current=page]:text-primary"
                    >
                      <span className="min-w-0 break-words">
                        {book?.id === item.id ? book.title : item.title}
                      </span>
                      {item.id === id && (
                        <ChevronRight
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </Link>
                    {book?.id === item.id && <WikiBookChapters book={book} />}
                  </li>
                ))}
              </ul>
            )}
            {book &&
              !context?.book &&
              !visibleItems.some((item) => item.id === book.id) && (
                <div className="mt-3 min-w-0">
                  <p className="break-words px-2 pb-1 text-sm font-medium text-primary">
                    {book.title}
                  </p>
                  <WikiBookChapters book={book} />
                </div>
              )}
            {loading && (
              <p
                role="status"
                className="px-2 py-2 text-xs text-muted-foreground"
              >
                正在读取目录…
              </p>
            )}
            {failure && (
              <div className="pt-2">
                <RequestFailure
                  title="无法读取目录"
                  failure={failure}
                  onRetry={retry}
                  onRefresh={retry}
                />
              </div>
            )}
            {next && !failure && (
              <Button
                size="sm"
                variant="ghost"
                disabled={loading}
                onClick={loadMore}
              >
                更多知识页
              </Button>
            )}
            {!visibleItems.length &&
              !book &&
              !next &&
              !loading &&
              !failure &&
              !books.items.length &&
              !books.next &&
              !books.loading &&
              !books.failure && (
                <p className="px-2 py-2 text-sm text-muted-foreground">
                  暂无可阅读的手册。
                </p>
              )}
          </div>
        </nav>
        {book ? (
          <div className="min-w-0">
            <WikiBookArticle key={book.id} book={book} />
            {context?.book && <WikiBookNeighbors context={context} />}
            {contextError && (
              <div className="mx-5 mb-6">
                <RequestFailure
                  title="无法读取所属手册"
                  failure={contextError}
                  onRetry={retryContext}
                  onRefresh={retryContext}
                />
              </div>
            )}
          </div>
        ) : id ? (
          <div className="space-y-3 p-6 sm:p-8">
            {error ? (
              <RequestFailure
                title="无法打开此知识页"
                failure={error}
                onRetry={retryBook}
                onRefresh={retryBook}
              />
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                正在读取手册…
              </p>
            )}
            {admin && error && (
              <Link
                className="block text-sm text-primary underline"
                to={wikiStudioHref(id)}
              >
                打开编辑工作台
              </Link>
            )}
          </div>
        ) : (
          <div className="px-6 py-10 sm:px-10">
            <h1 className="text-xl font-semibold">阅读团队知识</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              已发布且你有权访问的手册会出现在目录中。
            </p>
            {books.items[0] && (
              <Button
                asChild
                className="mt-5 max-w-full whitespace-normal text-left"
                size="sm"
              >
                <Link to={wikiBookHref(books.items[0].id)}>
                  打开手册：{books.items[0].title}
                </Link>
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function useWikiBookContext(id?: string) {
  const [context, setContext] = useState<WikiBookContext>();
  const [error, setError] = useState<RequestFailureInfo>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) return;
    const stop = new AbortController();
    wikiBooksApi.containing(id, stop.signal).then(
      (result) => {
        if (!stop.signal.aborted) setContext(result);
      },
      (reason) => {
        if (!stop.signal.aborted) setError(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [id, attempt]);
  return {
    context,
    error,
    retry: () => {
      setError(undefined);
      setAttempt((value) => value + 1);
    },
  };
}

function useWikiPublication(id?: string) {
  const [result, setResult] = useState<{
    book?: WikiPage;
    error?: RequestFailureInfo;
  }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    const stop = new AbortController();
    wikiApi.get(id, 'published', stop.signal).then(
      (book) => {
        if (stop.signal.aborted) return;
        setResult(
          book.status === 'published'
            ? { book }
            : { error: requestFailure(httpError(404, null)) },
        );
      },
      (reason) => {
        if (!stop.signal.aborted) setResult({ error: requestFailure(reason) });
      },
    );
    return () => stop.abort();
  }, [id, attempt]);

  function retry() {
    setResult(undefined);
    setAttempt((value) => value + 1);
  }
  return { ...result, retry };
}
