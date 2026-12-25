import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import {
  wikiReviewSchedulesApi,
  type WikiDueReviewCursor,
  type WikiDueReviewPage,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { wikiReviewScheduleHref } from '@/lib/wiki-navigation';

export function WikiDueReviewsPage() {
  const actor = useWikiActor();
  return <DueReviews key={actor.key} />;
}

function DueReviews() {
  const [after, setAfter] = useState<WikiDueReviewCursor>();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<WikiDueReviewPage>();
  const [failure, setFailure] = useState<RequestFailureInfo>();

  function load(cursor?: WikiDueReviewCursor) {
    setResult(undefined);
    setFailure(undefined);
    setAfter(cursor);
    setRefresh((value) => value + 1);
  }

  useEffect(() => {
    const stop = new AbortController();
    wikiReviewSchedulesApi.list(after, stop.signal).then(
      (page) => {
        if (!stop.signal.aborted) setResult(page);
      },
      (reason) => {
        if (!stop.signal.aborted) setFailure(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [after, refresh]);

  return (
    <div className="max-w-4xl space-y-5">
      <Link to="/wiki/studio" className="text-sm text-primary hover:underline">
        ← 返回编辑工作台
      </Link>
      <PageHeader
        eyebrow="知识手册"
        title="到期复核"
        description="查看已到复核日期且原文仍可核对的发布版。原文失效请到来源复核待办处理。"
      />
      <Link
        to="/wiki/studio/source-reviews"
        className="inline-block text-sm text-primary hover:underline"
      >
        打开来源复核待办
      </Link>
      {failure && (
        <RequestFailure
          title="无法读取到期复核"
          failure={failure}
          onRetry={() => load(after)}
        />
      )}
      {!result && !failure && (
        <p role="status" className="text-sm text-muted-foreground">
          正在查看复核计划…
        </p>
      )}
      {result?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          本页没有待复核的知识页。
        </p>
      )}
      {Boolean(result?.items.length) && (
        <ul
          className="divide-y divide-border rounded-xl border border-border bg-card px-4"
          aria-label="到期知识页"
        >
          {result?.items.map((item) => (
            <li
              key={item.pageId}
              className="flex flex-wrap items-baseline justify-between gap-3 py-4"
            >
              <div className="space-y-1">
                <Link
                  to={wikiReviewScheduleHref(item.pageId)}
                  className="font-semibold text-primary hover:underline"
                >
                  {item.title}
                </Link>
                <p className="text-sm text-muted-foreground">
                  发布版 · 第 {item.revision} 版
                </p>
              </div>
              <p className="text-sm text-muted-foreground">
                {item.dueOn < result.today ? '已逾期' : '今日到期'} ·{' '}
                <time dateTime={item.dueOn}>{item.dueOn}</time>
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {after && (
          <Button size="sm" variant="outline" onClick={() => load()}>
            回到首页
          </Button>
        )}
        {result?.next && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => load(result.next ?? undefined)}
          >
            下一页
          </Button>
        )}
      </div>
    </div>
  );
}
