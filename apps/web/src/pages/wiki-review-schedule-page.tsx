import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { wikiReviewScheduleChanged } from '@/components/wiki-review-reminder';
import {
  wikiReviewSchedulesApi,
  type WikiReviewScheduleContext,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import {
  wikiDueReviewsHref,
  wikiReadingHref,
  wikiStudioHref,
} from '@/lib/wiki-navigation';

export function WikiReviewSchedulePage() {
  const { id } = useParams<{ id: string }>();
  const actor = useWikiActor();
  return id ? <ScheduleWorkspace key={`${id}:${actor.key}`} id={id} /> : null;
}

function ScheduleWorkspace({ id }: { id: string }) {
  const [context, setContext] = useState<WikiReviewScheduleContext>();
  const [dueOn, setDueOn] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [actionFailure, setActionFailure] = useState<RequestFailureInfo>();
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const stop = new AbortController();
    wikiReviewSchedulesApi.get(id, stop.signal).then(
      (current) => {
        if (stop.signal.aborted) return;
        setContext(current);
        setDueOn(current.dueOn ?? '');
      },
      (reason) => {
        if (!stop.signal.aborted) setFailure(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [id, refresh]);

  function reload() {
    setContext(undefined);
    setFailure(undefined);
    setActionFailure(undefined);
    setConfirmed(false);
    setRefresh((count) => count + 1);
  }

  async function change(action: 'save' | 'cancel' | 'complete') {
    if (!context || pending.current) return;
    const stop = new AbortController();
    pending.current = stop;
    setBusy(true);
    setNotice('');
    setActionFailure(undefined);
    const version = {
      stateVersion: context.stateVersion,
      scheduleVersion: context.scheduleVersion,
    };
    try {
      const schedule =
        action === 'complete'
          ? await wikiReviewSchedulesApi.complete(id, version, stop.signal)
          : await wikiReviewSchedulesApi.save(
              id,
              { ...version, dueOn: action === 'cancel' ? null : dueOn },
              stop.signal,
            );
      if (stop.signal.aborted) return;
      setContext({ ...context, ...schedule });
      setDueOn(schedule.dueOn ?? '');
      setConfirmed(false);
      setNotice(
        action === 'complete'
          ? '已完成本次复核，发布版不变。'
          : action === 'cancel'
            ? '已取消复核计划。'
            : '已保存复核日期。',
      );
      window.dispatchEvent(new Event(wikiReviewScheduleChanged));
    } catch (reason) {
      if (!stop.signal.aborted) setActionFailure(requestFailure(reason));
    } finally {
      if (!stop.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (context && dueOn >= context.today && dueOn !== context.dueOn)
      void change('save');
  }

  return (
    <div className="max-w-3xl space-y-5">
      <div className="flex flex-wrap gap-4 text-sm">
        <Link
          to={wikiStudioHref(id, 'published')}
          className="text-primary hover:underline"
        >
          ← 返回知识页工作台
        </Link>
        <Link to={wikiDueReviewsHref} className="text-primary hover:underline">
          查看到期复核
        </Link>
      </div>
      <PageHeader
        eyebrow="知识手册 · 维护"
        title="复核计划"
        description="按北京时间安排下一次复核。到期后在站内顶栏提醒，不会自动修改或撤回发布版。"
      />
      {notice && (
        <p role="status" className="text-sm text-primary">
          {notice}
        </p>
      )}
      {failure && (
        <RequestFailure
          title="无法读取复核计划"
          failure={failure}
          onRetry={reload}
        />
      )}
      {actionFailure && (
        <RequestFailure
          title="未能更新复核计划"
          failure={actionFailure}
          onRefresh={reload}
        />
      )}
      {!context && !failure && (
        <p role="status" className="text-sm text-muted-foreground">
          正在核对发布版权限…
        </p>
      )}
      {context && (
        <section
          aria-label="知识页复核安排"
          className="space-y-4 rounded-xl border border-border bg-card p-5"
        >
          <p className="text-sm">
            <Link
              to={wikiReadingHref(id)}
              target="_blank"
              rel="noopener"
              className="font-medium text-primary hover:underline"
            >
              打开第 {context.revision} 版发布正文
            </Link>
            {context.reviewedRevision !== null && (
              <span className="ml-3 text-muted-foreground">
                上次完成复核：第 {context.reviewedRevision} 版
              </span>
            )}
          </p>
          <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-sm">
              <span>下次复核日期</span>
              <Input
                type="date"
                min={context.today}
                max="9999-12-31"
                required
                value={dueOn}
                disabled={busy}
                onChange={(event) => setDueOn(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              disabled={
                busy || dueOn < context.today || dueOn === context.dueOn
              }
            >
              保存复核日期
            </Button>
            {context.dueOn && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void change('cancel')}
              >
                取消计划
              </Button>
            )}
          </form>
          {context.dueOn && (
            <div className="space-y-3 border-t border-border pt-3">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                已核对当前发布版及其原文
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!confirmed || busy}
                onClick={() => void change('complete')}
              >
                完成本次复核
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
