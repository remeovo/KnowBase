import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { RequestFailure } from '@/components/request-failure';
import { wikiBooksApi, type WikiBookHit } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { wikiChapterAnchor, wikiReadingHref } from '@/lib/wiki-navigation';

export function WikiBookSearch({ bookId }: { bookId: string }) {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [items, setItems] = useState<WikiBookHit[]>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [bookId]);

  function stop() {
    pending.current?.abort();
    setItems(undefined);
    setFailure(undefined);
    setLoading(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    search(query.trim());
  }

  async function search(term: string) {
    if (!term) return;
    stop();
    const controller = new AbortController();
    pending.current = controller;
    setSearched(term);
    setLoading(true);
    try {
      const result = await wikiBooksApi.search(bookId, term, controller.signal);
      if (!controller.signal.aborted) setItems(result.items);
    } catch (reason) {
      if (!controller.signal.aborted) setFailure(requestFailure(reason));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <section
      id="wiki-book-search"
      className="space-y-3 border-b border-border px-5 py-5 sm:px-9"
      aria-label="书内搜索"
    >
      <form
        role="search"
        aria-label="搜索本手册"
        onSubmit={submit}
        className="space-y-2"
      >
        <label
          htmlFor="wiki-book-search-term"
          className="text-sm font-semibold"
        >
          搜索本手册
        </label>
        <div className="flex gap-2">
          <Input
            id="wiki-book-search-term"
            value={query}
            maxLength={80}
            placeholder="输入标题、章节或正文关键词"
            onChange={(event) => {
              setQuery(event.target.value);
              stop();
            }}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!query.trim() || loading}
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
          onRetry={() => void search(searched)}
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
