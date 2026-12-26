import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { RequestFailure } from '@/components/request-failure';
import { wikiBooksApi, type WikiBookHit } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  wikiBookSearchAnchor,
  wikiChapterAnchor,
  wikiReadingHref,
} from '@/lib/wiki-navigation';

export function WikiBookSearch({ bookId }: { bookId: string }) {
  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const term = (params.get('q') ?? '').trim().slice(0, 80);
  return (
    <WikiBookSearchPanel
      key={`${bookId}:${term}`}
      bookId={bookId}
      term={term}
      focusSearch={hash === `#${wikiBookSearchAnchor}`}
      onSearch={(next) =>
        setParams((current) => {
          const updated = new URLSearchParams(current);
          if (next) updated.set('q', next);
          else updated.delete('q');
          return updated;
        })
      }
    />
  );
}

function WikiBookSearchPanel({
  bookId,
  term,
  focusSearch,
  onSearch,
}: {
  bookId: string;
  term: string;
  focusSearch: boolean;
  onSearch: (term: string) => void;
}) {
  const [query, setQuery] = useState(term);
  const input = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    { items: WikiBookHit[] } | { failure: RequestFailureInfo }
  >();
  useEffect(() => {
    if (!focusSearch) return;
    input.current?.focus({ preventScroll: true });
    input.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focusSearch]);

  useEffect(() => {
    if (!term) return;
    const pending = new AbortController();
    wikiBooksApi.search(bookId, term, pending.signal).then(
      (response) => {
        if (!pending.signal.aborted) setResult({ items: response.items });
      },
      (error: unknown) => {
        if (!pending.signal.aborted)
          setResult({ failure: requestFailure(error) });
      },
    );
    return () => pending.abort();
  }, [bookId, term, attempt]);

  const loading = Boolean(term && !result);
  const items = result && 'items' in result ? result.items : undefined;
  const failure = result && 'failure' in result ? result.failure : undefined;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (query.trim() === term) retry();
    else onSearch(query.trim());
  }

  function retry() {
    setResult(undefined);
    setAttempt((value) => value + 1);
  }

  return (
    <section
      id={wikiBookSearchAnchor}
      className="space-y-3 border-b border-border px-5 py-5 sm:px-9"
      aria-label="书内搜索"
    >
      <form
        role="search"
        aria-label="搜索本手册"
        onSubmit={submit}
        className="space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="wiki-book-search-term"
            className="text-sm font-semibold"
          >
            搜索本手册
          </label>
          {term && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onSearch('')}
            >
              清除搜索
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Input
            ref={input}
            id="wiki-book-search-term"
            value={query}
            maxLength={80}
            placeholder="输入标题、章节或正文关键词"
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!query.trim() || (loading && query.trim() === term)}
          >
            <Search size={15} aria-hidden="true" /> 搜索
          </Button>
        </div>
      </form>
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          正在搜索…
        </p>
      )}
      {failure && (
        <RequestFailure
          title="无法搜索手册"
          failure={failure}
          onRetry={retry}
        />
      )}
      {items && !items.length && (
        <p role="status" className="text-sm text-muted-foreground">
          没有找到可阅读的结果，试试更短的关键词。
        </p>
      )}
      {items && items.length > 0 && (
        <ul aria-label="书内搜索结果" className="divide-y divide-border">
          {items.map((hit) => (
            <li key={hit.pageId} className="space-y-1 py-3">
              <Link
                to={wikiReadingHref(
                  hit.pageId,
                  hit.section
                    ? wikiChapterAnchor(
                        hit.section.sectionId ?? hit.section.position,
                      )
                    : undefined,
                )}
                className="break-words text-sm font-semibold text-primary hover:underline"
              >
                {hit.title}
                {hit.section && (
                  <span className="font-normal"> › {hit.section.heading}</span>
                )}
              </Link>
              {hit.excerpt && (
                <p className="break-words text-xs leading-6 text-muted-foreground">
                  {hit.excerpt}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
