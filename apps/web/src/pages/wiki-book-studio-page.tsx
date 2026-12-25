import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { WikiBookEditor } from '@/components/wiki-book-editor';
import { wikiBooksApi, type WikiManagedBook } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { useWikiCatalog } from '@/lib/use-wiki-catalog';
import { wikiBookHref } from '@/lib/wiki-navigation';

export function WikiBookStudioPage() {
  const actor = useWikiActor();
  return actor.admin ? (
    <BookStudio key={actor.key} />
  ) : (
    <p role="alert">只有管理员可以编排知识手册。</p>
  );
}

function BookStudio() {
  const [params, setParams] = useSearchParams();
  const id = params.get('edit');
  const list = useWikiCatalog(wikiBooksApi.listManaged);

  function saved(id: string) {
    list.reload();
    if (id !== params.get('edit')) setParams({ edit: id }, { replace: true });
  }

  return (
    <div className="space-y-5">
      <Link to="/wiki/studio" className="text-sm text-primary hover:underline">
        ← 返回编辑工作台
      </Link>
      <PageHeader
        eyebrow="知识手册"
        title="手册编排"
        description="将各自发布的知识页排成一本手册。编排不修改或发布正文。"
      />
      <div className="grid items-start gap-4 md:grid-cols-[minmax(11rem,24%)_minmax(0,1fr)]">
        <nav
          aria-label="管理手册"
          className="min-w-0 space-y-2 rounded-xl border border-border bg-muted/35 p-4"
        >
          <Button asChild size="sm" variant="outline">
            <Link to="/wiki/studio/books">新建手册</Link>
          </Button>
          <ul className="divide-y divide-border">
            {list.items.map((item) => (
              <li key={item.id}>
                <Link
                  to={`?edit=${encodeURIComponent(item.id)}`}
                  aria-current={item.id === id ? 'page' : undefined}
                  className="block break-words rounded px-2 py-2 text-sm hover:bg-muted aria-[current=page]:font-semibold aria-[current=page]:text-primary"
                >
                  {item.title}
                </Link>
              </li>
            ))}
          </ul>
          {list.loading && (
            <p role="status" className="text-xs text-muted-foreground">
              正在读取手册…
            </p>
          )}
          {list.failure && (
            <RequestFailure
              title="无法读取手册"
              failure={list.failure}
              onRetry={list.retry}
              onRefresh={list.retry}
            />
          )}
          {list.next && !list.failure && (
            <Button
              size="sm"
              variant="ghost"
              onClick={list.loadMore}
              disabled={list.loading}
            >
              更多手册
            </Button>
          )}
        </nav>
        {id ? (
          <ManagedBook key={id} id={id} onSaved={saved} />
        ) : (
          <WikiBookEditor onSaved={saved} onRefresh={list.reload} />
        )}
      </div>
    </div>
  );
}

function ManagedBook({
  id,
  onSaved,
}: {
  id: string;
  onSaved: (id: string) => void;
}) {
  const [result, setResult] = useState<
    { book: WikiManagedBook } | { error: RequestFailureInfo }
  >();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    wikiBooksApi.manage(id, stop.signal).then(
      (book) => {
        if (!stop.signal.aborted) setResult({ book });
      },
      (reason) => {
        if (!stop.signal.aborted) setResult({ error: requestFailure(reason) });
      },
    );
    return () => stop.abort();
  }, [id, attempt]);

  function reload() {
    setResult(undefined);
    setAttempt((value) => value + 1);
  }

  if (!result)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在读取手册编排…
      </p>
    );
  if ('error' in result)
    return (
      <RequestFailure
        title="无法编辑手册"
        failure={result.error}
        onRetry={reload}
        onRefresh={reload}
      />
    );
  return (
    <div className="min-w-0 space-y-3">
      <Link
        to={wikiBookHref(id)}
        className="text-sm text-primary hover:underline"
      >
        打开读者视图
      </Link>
      <WikiBookEditor
        initial={result.book}
        onSaved={onSaved}
        onRefresh={reload}
      />
    </div>
  );
}
