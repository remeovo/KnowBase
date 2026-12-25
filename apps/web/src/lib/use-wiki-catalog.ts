import { useCallback, useEffect, useState } from 'react';
import { wikiApi } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

export function listUnfiledWikiPages(before?: string, signal?: AbortSignal) {
  return wikiApi.list('published', before, signal, 'unfiled');
}

export function useWikiCatalog<Item extends { id: string }>(
  list: (
    before?: string,
    signal?: AbortSignal,
  ) => Promise<{ items: Item[]; next: string | null }>,
) {
  const [request, setRequest] = useState<{ before?: string }>({});
  const [items, setItems] = useState<Item[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [completed, setCompleted] = useState<typeof request>();
  const [failure, setFailure] = useState<RequestFailureInfo>();

  useEffect(() => {
    const stop = new AbortController();
    list(request.before, stop.signal).then(
      (result) => {
        if (stop.signal.aborted) return;
        setItems((previous) =>
          request.before
            ? [
                ...new Map(
                  [...previous, ...result.items].map((item) => [item.id, item]),
                ).values(),
              ]
            : result.items,
        );
        setNext(result.next);
        setFailure(undefined);
        setCompleted(request);
      },
      (reason) => {
        if (stop.signal.aborted) return;
        setFailure(requestFailure(reason));
        setCompleted(request);
      },
    );
    return () => stop.abort();
  }, [request, list]);

  const hide = useCallback((id: string) => {
    setItems((previous) => previous.filter((item) => item.id !== id));
  }, []);
  const loading = completed !== request;
  return {
    items,
    next,
    loading,
    failure: loading ? undefined : failure,
    hide,
    retry: () => setRequest({ ...request }),
    reload: () => setRequest({}),
    loadMore: () => {
      if (!loading && next) setRequest({ before: next });
    },
  };
}
