import { useEffect, useState } from 'react';
import { RequestFailure } from '@/components/request-failure';
import { TravelPolicyReviewForm } from '@/components/travel-policy-review-form';
import { Button } from '@/components/ui/button';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  formatTravelAmount,
  travelPolicyApi,
  type TravelPolicy,
} from '@/lib/travel-policy-api';

export function TravelPolicyReview() {
  const [selection, setSelection] = useState<TravelPolicy>();
  const [notice, setNotice] = useState('');
  const [after, setAfter] = useState<string>();
  const [list, setList] = useState<{
    items: TravelPolicy[];
    next: string | null;
  }>();
  const [error, setError] = useState<RequestFailureInfo>();
  const [revision, setRevision] = useState(0);
  const [withdrawing, setWithdrawing] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    travelPolicyApi.list(after, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted) setList(page);
      },
      (reason) => {
        if (!controller.signal.aborted) setError(requestFailure(reason));
      },
    );
    return () => controller.abort();
  }, [after, revision]);

  function refresh(message: string) {
    setNotice(message);
    setSelection(undefined);
    setList(undefined);
    setError(undefined);
    setRevision((value) => value + 1);
  }

  async function withdraw(policy: TravelPolicy) {
    if (withdrawing) return;
    setWithdrawing(policy.id);
    setError(undefined);
    setNotice('');
    try {
      await travelPolicyApi.withdraw(policy.id, policy.revision);
      refresh('条款已停用。');
    } catch (reason) {
      setError(requestFailure(reason));
    } finally {
      setWithdrawing(undefined);
    }
  }

  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <TravelPolicyReviewForm
        key={selection?.id ?? `new-${revision}`}
        policy={selection}
        onSaved={() => refresh('条款已审核并启用。')}
      />
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">已审核条款</h2>
          {selection && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelection(undefined)}
            >
              审核新条款
            </Button>
          )}
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {error && <RequestFailure title="条款操作失败" failure={error} />}
        {!list && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            正在加载…
          </p>
        )}
        {list?.items.length === 0 && (
          <p className="text-sm text-muted-foreground">当前没有已审核条款。</p>
        )}
        {list && (
          <ul className="divide-y">
            {list.items.map((item) => (
              <li key={item.id} className="space-y-2 py-3">
                <div className="flex flex-wrap justify-between gap-2 text-sm">
                  <strong>
                    {item.city} · {item.traveler}
                  </strong>
                  <span className="tabular-nums">
                    {formatTravelAmount(item.amountFen)} 元/晚
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {item.title} · {item.startsOn} 起
                  {item.endsBefore && `，${item.endsBefore} 起失效`}
                </p>
                <p className="text-sm">
                  {!item.current
                    ? '原文待复核'
                    : item.enabled
                      ? '已启用'
                      : '已停用'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setSelection(item)}
                  >
                    复核条款
                  </Button>
                  {item.enabled && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={Boolean(withdrawing)}
                      onClick={() => void withdraw(item)}
                    >
                      停用
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          {after && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setList(undefined);
                setError(undefined);
                setAfter(undefined);
              }}
            >
              首页
            </Button>
          )}
          {list?.next && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setList(undefined);
                setError(undefined);
                setAfter(list.next ?? undefined);
              }}
            >
              下一页
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
