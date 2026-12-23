import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  documentsApi,
  type FeedbackSource,
  type ResolvedSource,
} from '@/lib/api';
import { requestFailure } from '@/lib/api-error';
import { sourceHref } from '@/lib/source-href';

function FeedbackSourceItem({ source }: { source: FeedbackSource }) {
  const { documentId, sourceId, sourceReference } = source;
  const href = sourceHref(documentId, undefined, sourceReference);
  const query = href.slice(href.indexOf('?'));
  const [result, setResult] = useState<{
    source?: ResolvedSource;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    void documentsApi.resolveSource(documentId, query, controller.signal).then(
      (source) => {
        if (!controller.signal.aborted) setResult({ source });
      },
      (error) => {
        if (controller.signal.aborted) return;
        const failure = requestFailure(error);
        setResult({
          error:
            failure.code === 'CONFLICT' ? '来源已换版或下线' : failure.message,
        });
      },
    );
    return () => controller.abort();
  }, [documentId, query]);

  return (
    <li className="rounded-md border border-border p-3 text-sm">
      <p>
        [{sourceId}] · v{sourceReference.version}
      </p>
      {result?.source ? (
        <>
          <Link className="font-medium underline" to={href}>
            {result.source.title}
          </Link>
          {result.source.excerpt && (
            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
              {result.source.excerpt}
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground">
          {result?.error ?? '正在核对引用…'}
        </p>
      )}
    </li>
  );
}

export function FeedbackSourceList({ sources }: { sources: FeedbackSource[] }) {
  if (!sources.length)
    return (
      <p className="text-sm text-muted-foreground">
        这次回答没有可回读的文档引用。
      </p>
    );
  return (
    <ul className="space-y-2">
      {sources.map((source) => (
        <FeedbackSourceItem
          key={`${source.sourceId}:${source.sourceReference.generation}:${source.sourceReference.chunkIndex}`}
          source={source}
        />
      ))}
    </ul>
  );
}
