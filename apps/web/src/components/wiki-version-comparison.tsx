import { useEffect, useState } from 'react';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { WikiRevisionContent } from '@/components/wiki-revision-content';
import { wikiApi, type WikiHistory, type WikiRevision } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

export function WikiVersionComparison({
  id,
  items,
}: {
  id: string;
  items: WikiHistory['items'];
}) {
  const [left, setLeft] = useState(items[1]?.revision ?? 0);
  const [right, setRight] = useState(items[0]?.revision ?? 0);
  const [pair, setPair] = useState<{ left: number; right: number }>();
  const [result, setResult] = useState<
    { versions: WikiRevision[] } | { error: RequestFailureInfo }
  >();

  useEffect(() => {
    if (!pair) return;
    const stop = new AbortController();
    Promise.all(
      [pair.left, pair.right].map((revision) =>
        wikiApi.revision(id, revision, stop.signal),
      ),
    ).then(
      (versions) => {
        if (!stop.signal.aborted) setResult({ versions });
      },
      (reason) => {
        if (!stop.signal.aborted) setResult({ error: requestFailure(reason) });
      },
    );
    return () => stop.abort();
  }, [id, pair]);

  function change(setVersion: (value: number) => void, value: string) {
    setVersion(Number(value));
    setPair(undefined);
    setResult(undefined);
  }

  if (items.length < 2) return null;
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <h3 className="font-semibold">版本对比</h3>
      <div className="flex flex-wrap items-end gap-3">
        {(
          [
            ['左侧版本', left, setLeft],
            ['右侧版本', right, setRight],
          ] as const
        ).map(([label, value, setter]) => (
          <label key={label} className="grid gap-1 text-sm">
            {label}
            <select
              className="rounded-md border border-input bg-background p-2"
              value={value}
              onChange={(event) => change(setter, event.target.value)}
            >
              <option value={0}>选择版本</option>
              {items.map((item) => (
                <option key={item.revision} value={item.revision}>
                  第 {item.revision} 版
                </option>
              ))}
            </select>
          </label>
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={!left || !right || left === right}
          onClick={() => {
            setResult(undefined);
            setPair({ left, right });
          }}
        >
          对比版本
        </Button>
      </div>
      {pair && !result && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取两个版本…
        </p>
      )}
      {result && 'error' in result && (
        <RequestFailure title="无法对比版本" failure={result.error} />
      )}
      {result && 'versions' in result && (
        <div className="grid gap-4 lg:grid-cols-2">
          {result.versions.map((version) => (
            <article key={version.revision} className="min-w-0 space-y-2">
              <p className="text-xs font-semibold text-primary">
                第 {version.revision} 版
              </p>
              <h4 className="break-words font-semibold">{version.title}</h4>
              <WikiRevisionContent revision={version} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
