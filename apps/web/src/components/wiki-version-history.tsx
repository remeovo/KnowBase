import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { WikiVersionComparison } from '@/components/wiki-version-comparison';
import { wikiApi, type WikiHistory, type WikiView } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

type PendingAction =
  { type: 'withdraw' } | { type: 'restore'; revision: number };

export function WikiVersionHistory({
  id,
  admin,
  view,
  onChange,
}: {
  id: string;
  admin: boolean;
  view?: WikiView;
  onChange: (view: WikiView, notice: string) => void;
}) {
  const [history, setHistory] = useState<WikiHistory>();
  const [error, setError] = useState<RequestFailureInfo>();
  const [pending, setPending] = useState<PendingAction>();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState<{ before: number; stateVersion: number }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    wikiApi.history(id, more?.before, stop.signal).then(
      (result) => {
        if (stop.signal.aborted) return;
        setLoadingMore(false);
        if (more && more.stateVersion !== result.stateVersion) {
          setHistory(undefined);
          setPending(undefined);
          setMore(undefined);
          return;
        }
        setHistory((previous) =>
          more && previous
            ? { ...result, items: [...previous.items, ...result.items] }
            : result,
        );
      },
      (reason) => {
        if (stop.signal.aborted) return;
        setLoadingMore(false);
        setError(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [id, more, generation]);

  function reload() {
    setHistory(undefined);
    setPending(undefined);
    setError(undefined);
    setMore(undefined);
    setGeneration((value) => value + 1);
  }

  async function confirm() {
    if (!history || !pending || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (pending.type === 'withdraw') {
        await wikiApi.withdraw(id, history.stateVersion);
        onChange('default', '已撤回发布，其他读者不再能打开此知识页。');
      } else {
        await wikiApi.restore(id, history.stateVersion, pending.revision);
        onChange(
          'draft',
          `已将第 ${pending.revision} 版恢复为新草稿，需重新审核。`,
        );
      }
    } catch (reason) {
      setError(requestFailure(reason));
    } finally {
      setBusy(false);
      setPending(undefined);
    }
  }

  return (
    <section
      className="space-y-4 rounded-xl border border-border bg-card p-5"
      aria-label="版本管理"
    >
      <h2 className="font-semibold">版本记录</h2>
      {!history && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取版本记录…
        </p>
      )}
      {error && (
        <RequestFailure
          title="版本操作未完成"
          failure={error}
          onRetry={reload}
          onRefresh={reload}
        />
      )}
      {history && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {history.hasPublication && view !== 'published' && (
              <Link to="?view=published" className="text-primary underline">
                查看发布版
              </Link>
            )}
            {history.hasDraft && view !== 'draft' && (
              <Link to="?view=draft" className="text-primary underline">
                查看待审草稿
              </Link>
            )}
            {admin && history.hasPublication && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || Boolean(pending)}
                onClick={() => setPending({ type: 'withdraw' })}
              >
                撤回发布
              </Button>
            )}
          </div>
          {pending && (
            <div
              className="space-y-2 rounded-md border border-border bg-secondary/60 p-3"
              role="group"
              aria-label="确认版本操作"
            >
              <p className="text-sm">
                {pending.type === 'withdraw'
                  ? '撤回后读者无法访问当前发布版，草稿和历史仍会保留。'
                  : `恢复第 ${pending.revision} 版将创建新草稿${history.hasDraft ? '，现有草稿转入历史' : ''}，不会直接发布。`}
              </p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void confirm()}
                >
                  {pending.type === 'withdraw' ? '确认撤回' : '确认恢复为草稿'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setPending(undefined)}
                >
                  取消
                </Button>
              </div>
            </div>
          )}
          {history.items.length === 0 && (
            <p className="text-sm text-muted-foreground">
              目前没有可见的版本。原文变更或撤权后，对应版本将隐藏。
            </p>
          )}
          <ul className="divide-y divide-border text-sm">
            {history.items.map((item) => (
              <li
                key={item.revision}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0 break-words">
                  <span className="mr-2 whitespace-nowrap font-medium text-primary">
                    第 {item.revision} 版
                  </span>
                  <span>{item.title}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {item.status === 'published'
                      ? '当前发布'
                      : item.status === 'draft'
                        ? '待审核'
                        : item.publishedAt
                          ? '曾发布'
                          : '历史草稿'}
                    {item.restoredFrom !== null &&
                      ` · 恢复自第 ${item.restoredFrom} 版`}
                  </span>
                </div>
                {admin &&
                  (item.status === 'archived' ||
                    (item.status === 'published' && history.hasDraft)) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`恢复第 ${item.revision} 版为草稿`}
                      disabled={busy || Boolean(pending)}
                      onClick={() =>
                        setPending({ type: 'restore', revision: item.revision })
                      }
                    >
                      恢复为草稿
                    </Button>
                  )}
              </li>
            ))}
          </ul>
          {history.next !== null && (
            <Button
              size="sm"
              variant="outline"
              disabled={loadingMore}
              onClick={() => {
                if (history.next !== null) {
                  setLoadingMore(true);
                  setError(undefined);
                  setMore({
                    before: history.next,
                    stateVersion: history.stateVersion,
                  });
                }
              }}
            >
              加载更早版本
            </Button>
          )}
          <WikiVersionComparison
            key={history.stateVersion}
            id={id}
            items={history.items}
          />
        </>
      )}
    </section>
  );
}
