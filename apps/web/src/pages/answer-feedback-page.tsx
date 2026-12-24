import { useEffect, useState } from 'react';
import {
  answerFeedbackApi,
  type FeedbackCase,
  type FeedbackStatus,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { FeedbackInvestigation } from '@/components/feedback-investigation';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const categoryLabels = {
  answer_wrong: '答案有误',
  citation_wrong: '引用不符',
  missing_material: '缺少资料',
};
const statusLabels: Record<FeedbackStatus, string> = {
  needs_diagnosis: '待归因',
  needs_verification: '待复验',
  verified: '已复验',
  regression: '回归用例',
};
const statusFilters: (FeedbackStatus | undefined)[] = [
  undefined,
  'needs_diagnosis',
  'needs_verification',
  'verified',
  'regression',
];
const pageSize = 30;

function feedbackStatus(item: FeedbackCase): FeedbackStatus {
  if (item.verifiedAt) return 'verified';
  return item.diagnosedAt ? 'needs_verification' : 'needs_diagnosis';
}

export function AnswerFeedbackPage() {
  const [status, setStatus] = useState<FeedbackStatus>();
  const [notice, setNotice] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [page, setPage] = useState<{
    items: FeedbackCase[];
    hasMore: boolean;
  }>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  useEffect(() => {
    const controller = new AbortController();
    void answerFeedbackApi.list({ offset, status }, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        if (offset > 0 && !next.items.length) {
          setOffset(0);
          return;
        }
        setPage(next);
      },
      (error) => {
        if (!controller.signal.aborted) setFailure(requestFailure(error));
      },
    );
    return () => controller.abort();
  }, [attempt, offset, status]);
  const reset = () => {
    setPage(undefined);
    setFailure(undefined);
  };
  const reload = () => {
    reset();
    setNotice(undefined);
    setAttempt((value) => value + 1);
  };
  const move = (next: number) => {
    reset();
    setNotice(undefined);
    setSelectedId(undefined);
    setOffset(next);
  };
  const selected = page?.items.find(({ id }) => id === selectedId);
  const changeStatus = (next: FeedbackStatus | undefined) => {
    if (status === next) return;
    move(0);
    setStatus(next);
  };
  const updateCase = (updated: FeedbackCase) => {
    reload();
    setNotice(
      `已保存，工单状态为「${statusLabels[feedbackStatus(updated)]}」。`,
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="内容管理"
        title="问答反馈"
        description="核对错误引用、记录修复，并用原问题复验。"
        actions={
          <Button variant="outline" size="sm" onClick={reload}>
            刷新列表
          </Button>
        }
      />
      <div
        role="group"
        aria-label="按反馈状态筛选"
        className="flex flex-wrap gap-1 border-b"
      >
        {statusFilters.map((filter) => (
          <button
            type="button"
            key={filter ?? 'all'}
            aria-pressed={status === filter}
            className={cn(
              'document-tab',
              status === filter && 'document-tab-active',
            )}
            onClick={() => changeStatus(filter)}
          >
            {filter ? statusLabels[filter] : '全部'}
          </button>
        ))}
      </div>
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {failure ? (
        <RequestFailure
          title="无法加载反馈"
          failure={failure}
          onRetry={reload}
        />
      ) : !page ? (
        <p aria-live="polite">正在加载…</p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(230px,1fr)_minmax(0,2fr)]">
          <div className="space-y-3">
            {page.items.length ? (
              <ul className="space-y-2">
                {page.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={selectedId === item.id}
                      onClick={() => setSelectedId(item.id)}
                      className="w-full break-words rounded-md border border-border bg-background p-3 text-left text-sm aria-pressed:border-primary aria-pressed:bg-accent"
                    >
                      <span className="block font-medium">
                        {item.question}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {item.note && `${categoryLabels[item.category]} · `}
                        {statusLabels[feedbackStatus(item)]}
                        {item.regressionAddedAt && ' · 已收录'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {status === 'regression'
                  ? '暂无回归用例。'
                  : status
                    ? `暂无${statusLabels[status]}的反馈。`
                    : '暂无反馈记录。'}
              </p>
            )}
            <div className="flex gap-2">
              {offset > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => move(offset - pageSize)}
                >
                  上一页
                </Button>
              )}
              {page.hasMore && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => move(offset + pageSize)}
                >
                  下一页
                </Button>
              )}
            </div>
          </div>
          {selected && (
            <FeedbackInvestigation
              key={`${selected.id}:${selected.revision}`}
              item={selected}
              onUpdate={updateCase}
            />
          )}
        </div>
      )}
    </div>
  );
}
