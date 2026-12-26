import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { TravelPolicyReview } from '@/components/travel-policy-review';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WikiSourceLink } from '@/components/wiki-source-link';
import { authStorage } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  formatTravelAmount,
  travelPolicyApi,
  type TravelFields,
  type TravelQuery,
  type TravelResult,
} from '@/lib/travel-policy-api';
import { useWikiActor } from '@/lib/use-wiki-actor';

const labels: Record<TravelFields, string> = {
  date: '具体出差日期',
  city: '目的地城市',
  traveler: '人员类别',
  approval: '是否已取得预审批',
};

export function TravelPolicyPage() {
  const actor = useWikiActor();
  const organization = useSyncExternalStore(
    authStorage.subscribe,
    () => authStorage.getUser()?.workspace?.kind === 'ORGANIZATION',
  );
  return organization ? (
    <TravelPolicyPanel key={actor.key} admin={actor.admin} />
  ) : (
    <PageHeader
      eyebrow="组织制度"
      title="差旅住宿标准"
      description="请先切换到组织工作区。"
      actions={<Link to="/ask">返回问答</Link>}
    />
  );
}

function TravelPolicyPanel({ admin }: { admin: boolean }) {
  const [review, setReview] = useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="组织制度"
        title="差旅住宿标准"
        description={
          review
            ? '从原文确认有效期、适用对象和上限。'
            : '按出差日期、目的地和人员类别查找已审核的标准。'
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {admin && (
              <Button
                variant="outline"
                type="button"
                onClick={() => setReview(!review)}
              >
                {review ? '查询标准' : '审核条款'}
              </Button>
            )}
            <Button variant="outline" asChild>
              <Link to="/ask">返回问答</Link>
            </Button>
          </div>
        }
      />
      {review ? <TravelPolicyReview /> : <TravelLookup />}
    </div>
  );
}

function TravelLookup() {
  const [report, setReport] = useState<{
    input: TravelQuery;
    result: TravelResult;
  }>();
  const [error, setError] = useState<RequestFailureInfo>();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const input = {
      date: String(values.get('date') ?? ''),
      city: String(values.get('city') ?? '').trim(),
      traveler: String(values.get('traveler') ?? '').trim(),
      approval:
        values.get('approval') === ''
          ? undefined
          : values.get('approval') === 'yes',
    };
    setBusy(true);
    setReport(undefined);
    setError(undefined);
    try {
      setReport({ input, result: await travelPolicyApi.lookup(input) });
    } catch (reason) {
      setError(requestFailure(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(16rem,21rem)_1fr]">
      <form
        className="space-y-4 rounded-xl border bg-card p-5"
        onSubmit={submit}
        onChange={() => {
          setReport(undefined);
          setError(undefined);
        }}
      >
        <fieldset className="space-y-3" disabled={busy}>
          <label className="block space-y-1 text-sm">
            <span>具体出差日期</span>
            <Input name="date" type="date" />
          </label>
          <label className="block space-y-1 text-sm">
            <span>目的地城市</span>
            <Input name="city" maxLength={80} placeholder="例如上海" />
          </label>
          <label className="block space-y-1 text-sm">
            <span>人员类别</span>
            <Input name="traveler" maxLength={80} placeholder="例如正式员工" />
          </label>
          <label className="block space-y-1 text-sm">
            <span>预审批</span>
            <select
              name="approval"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              <option value="">未填写</option>
              <option value="yes">已取得</option>
              <option value="no">未取得</option>
            </select>
          </label>
        </fieldset>
        <Button type="submit" disabled={busy}>
          {busy ? '正在查询…' : '查询住宿上限'}
        </Button>
      </form>
      {error && <RequestFailure title="查询未完成" failure={error} />}
      {report && <TravelLookupResult {...report} />}
    </div>
  );
}

function TravelLookupResult({
  input,
  result,
}: {
  input: TravelQuery;
  result: TravelResult;
}) {
  if (result.status === 'clarification')
    return (
      <p role="status" className="rounded-xl border bg-card p-5">
        请补充{result.fields.map((key) => labels[key]).join('、')}。
      </p>
    );
  if (result.status === 'insufficient')
    return (
      <p role="status" className="rounded-xl border bg-card p-5">
        未找到可核验的适用标准。
      </p>
    );
  return (
    <section
      aria-live="polite"
      className="space-y-4 rounded-xl border bg-card p-5"
    >
      <div>
        <h2 className="text-lg font-semibold">
          {result.status === 'conflict' ? '适用条款存在冲突' : '适用住宿上限'}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {input.date} · {input.city} · {input.traveler}
        </p>
      </div>
      {result.status === 'conflict' && (
        <p className="text-sm">以下条款同时适用，请向制度负责人确认。</p>
      )}
      <div className="space-y-4">
        {result.options.map(({ amountFen, evidence }) => (
          <article
            key={amountFen}
            className="space-y-3 border-l-2 border-primary pl-4"
          >
            <p className="text-2xl font-semibold tabular-nums">
              {formatTravelAmount(amountFen)}{' '}
              <span className="text-sm font-normal">元/晚</span>
            </p>
            {evidence.map((item, index) => (
              <div
                key={`${item.documentId}:${item.reference.chunkIndex}:${index}`}
                className="space-y-1"
              >
                <WikiSourceLink
                  {...item}
                  className="text-sm text-primary underline"
                >
                  {item.title}
                </WikiSourceLink>
                <p className="text-xs text-muted-foreground">
                  {item.startsOn} 起
                  {item.endsBefore && `，${item.endsBefore} 起失效`}
                </p>
                <blockquote className="whitespace-pre-wrap text-sm">
                  {item.quote}
                </blockquote>
              </div>
            ))}
          </article>
        ))}
      </div>
    </section>
  );
}
