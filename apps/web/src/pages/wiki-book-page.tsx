import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { WikiBookContents } from '@/components/wiki-book-contents';
import { WikiBookSearch } from '@/components/wiki-book-search';
import { wikiBooksApi, type WikiBook } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { wikiReadingHref } from '@/lib/wiki-navigation';

export function WikiBookPage() {
  const { id } = useParams<{ id: string }>();
  const actor = useWikiActor();
  return id ? <WikiBookCover key={`${actor.key}:${id}`} id={id} /> : null;
}

function WikiBookCover({ id }: { id: string }) {
  const [result, setResult] = useState<
    { book: WikiBook } | { error: RequestFailureInfo }
  >();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    wikiBooksApi.get(id, stop.signal).then(
      (book) => {
        if (!stop.signal.aborted) setResult({ book });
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

  const book = result && 'book' in result ? result.book : undefined;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link to="/wiki" className="text-sm text-primary hover:underline">
        ← 返回知识手册
      </Link>
      {!result && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取手册…
        </p>
      )}
      {result && 'error' in result && (
        <RequestFailure
          title="无法打开手册"
          failure={result.error}
          onRetry={retry}
          onRefresh={retry}
        />
      )}
      {book && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <header className="border-b border-border bg-muted/35 px-5 py-7 sm:px-9 sm:py-10">
            <p className="flex items-center gap-2 text-xs font-medium text-primary">
              <BookOpen size={16} aria-hidden="true" /> 知识手册
            </p>
            <h1
              className="mt-3 break-words text-3xl font-semibold leading-tight sm:text-4xl"
              style={{
                fontFamily:
                  '"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif',
              }}
            >
              {book.title}
            </h1>
            {book.description && (
              <p className="mt-4 max-w-[65ch] whitespace-pre-wrap break-words text-sm leading-7 text-muted-foreground">
                {book.description}
              </p>
            )}
            {book.pages[0] && (
              <Button asChild size="sm" className="mt-5">
                <Link to={wikiReadingHref(book.pages[0].id)}>
                  开始阅读 <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </Button>
            )}
          </header>
          <WikiBookSearch bookId={book.id} />
          <nav aria-label="阅读目录" className="px-5 py-5 sm:px-9">
            <h2 className="mb-2 text-sm font-semibold">阅读目录</h2>
            <WikiBookContents book={book} />
          </nav>
        </div>
      )}
    </div>
  );
}
