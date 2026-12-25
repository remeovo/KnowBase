import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import {
  wikiSourceReviewsApi,
  type WikiSourceReview,
  type WikiSourceReviewCursor,
  type WikiSourceReviewPage as ReviewPage,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { wikiRebuildHref, wikiStudioHref } from '@/lib/wiki-navigation';

const reasonName: Record<WikiSourceReview['reasons'][number], string> = {
  deleted: '原文已删除',
  unpublished: '原文不再发布',
  revision_changed: '原文已换版',
  index_changed: '原文索引已变化',
};

export function WikiSourceReviewPage() {
  const actor = useWikiActor();
  return <ReviewInbox key={actor.key} admin={actor.admin} />;
}

function ReviewInbox({ admin }: { admin: boolean }) {
  const [before, setBefore] = useState<WikiSourceReviewCursor>();
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<ReviewPage>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [actionFailure, setActionFailure] = useState<RequestFailureInfo>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const stop = new AbortController();
    wikiSourceReviewsApi.list(before, stop.signal).then(
      (result) => {
        if (!stop.signal.aborted) setPage(result);
      },
      (reason) => {
        if (!stop.signal.aborted) setFailure(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [before, refresh]);

  function load(cursor?: WikiSourceReviewCursor) {
    if (pending.current) return;
    setPage(undefined);
    setFailure(undefined);
    setActionFailure(undefined);
    setBefore(cursor);
    setRefresh((value) => value + 1);
  }

  async function acknowledge(item: WikiSourceReview) {
    if (pending.current) return;
    const stop = new AbortController();
    pending.current = stop;
    setBusy(true);
    setNotice('');
    setActionFailure(undefined);
    try {
      await wikiSourceReviewsApi.acknowledge(item, stop.signal);
      if (stop.signal.aborted) return;
      pending.current = null;
      setNotice('已标记为查看，知识页没有被修改或发布。');
      load(before);
    } catch (reason) {
      if (!stop.signal.aborted) setActionFailure(requestFailure(reason));
    } finally {
      if (!stop.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="max-w-4xl space-y-5">
      <Link to="/wiki/studio" className="text-sm text-primary hover:underline">
        ← 返回编辑工作台
      </Link>
      <PageHeader
        eyebrow="知识手册"
        title="来源复核待办"
        description={
          admin
            ? '查看当前草稿和发布版的来源变化。原文已删除或不再发布时，由管理员处理。'
            : '查看你负责且仍有原文权限的知识页。原文已删除或不再发布时，由管理员处理。'
        }
      />
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      {failure && (
        <RequestFailure
          title="无法读取复核待办"
          failure={failure}
          onRetry={() => load(before)}
        />
      )}
      {actionFailure && (
        <RequestFailure
          title="未能标记为已查看"
          failure={actionFailure}
          onRefresh={() => load(before)}
        />
      )}
      {!page && !failure && (
        <p role="status" className="text-sm text-muted-foreground">
          正在检查来源…
        </p>
      )}
      {page?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          这一页没有待复核的来源变化。
        </p>
      )}
      {Boolean(page?.items.length) && (
        <ul
          aria-label="待复核知识页"
          className="divide-y divide-border rounded-xl border border-border bg-card px-4"
        >
          {page?.items.map((item) => (
            <li
              key={`${item.pageId}:${item.revision}`}
              className="flex flex-wrap items-center justify-between gap-3 py-4"
            >
              <div className="space-y-1">
                <Link
                  className="font-semibold text-primary hover:underline"
                  to={wikiStudioHref(item.pageId, item.view)}
                >
                  {item.view === 'draft' ? '草稿' : '发布版'} · 第{' '}
                  {item.revision} 版
                  <span className="ml-2 font-mono text-xs font-normal">
                    {item.pageId.slice(-8)}
                  </span>
                </Link>
                <p className="text-sm text-muted-foreground">
                  {item.reasons.map((reason) => reasonName[reason]).join('、')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link to={wikiRebuildHref(item.pageId)}>用新版原文重建</Link>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void acknowledge(item)}
                >
                  标记已查看
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {before && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => load()}
          >
            回到首页
          </Button>
        )}
        {page?.next && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => load(page.next ?? undefined)}
          >
            下一页
          </Button>
        )}
      </div>
    </div>
  );
}
