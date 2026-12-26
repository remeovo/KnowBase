import { useState, type FormEvent } from 'react';
import { RequestFailure } from '@/components/request-failure';
import { TravelPolicySourcePicker } from '@/components/travel-policy-source-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WikiSourceLink } from '@/components/wiki-source-link';
import type { WikiCitation } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { travelPolicyApi, type TravelPolicy } from '@/lib/travel-policy-api';

function existingSource(
  policy: TravelPolicy,
): WikiCitation & { title: string } {
  const { documentId, title, version, contentId, generation, chunkIndex } =
    policy;
  return {
    documentId,
    title,
    reference: { version, contentId, generation, chunkIndex },
  };
}

export function TravelPolicyReviewForm({
  policy,
  onSaved,
}: {
  policy?: TravelPolicy;
  onSaved: () => void;
}) {
  const [source, setSource] = useState(
    policy?.current ? existingSource(policy) : undefined,
  );
  const [quote, setQuote] = useState(policy?.current ? policy.quote : '');
  const [error, setError] = useState<RequestFailureInfo>();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !source) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const approved = value('approved');
    setBusy(true);
    setError(undefined);
    try {
      await travelPolicyApi.approve(
        {
          ...source.reference,
          documentId: source.documentId,
          quote: quote.trim(),
          city: value('city'),
          traveler: value('traveler'),
          startsOn: value('startsOn'),
          endsBefore: value('endsBefore') || null,
          amountFen: Math.round(Number(value('amount')) * 100),
          approvedAmountFen: approved
            ? Math.round(Number(approved) * 100)
            : null,
          revision: policy?.revision,
        },
        policy?.id,
      );
      onSaved();
    } catch (reason) {
      setError(requestFailure(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">
        {policy ? '复核并更新条款' : '审核新条款'}
      </h2>
      {policy && !policy.current && (
        <p className="text-sm text-muted-foreground">
          原文已失效，请重新选择片段。
        </p>
      )}
      <TravelPolicySourcePicker
        selected={source}
        disabled={busy}
        onSelect={(item) => {
          setSource(item);
          setQuote(
            item.content.trim().length <= 1000 ? item.content.trim() : '',
          );
        }}
      />
      <form onSubmit={submit} className="space-y-4">
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          {source && (
            <WikiSourceLink
              {...source}
              className="text-sm text-primary underline sm:col-span-2"
            >
              已选原文 · {source.title}
            </WikiSourceLink>
          )}
          <label className="space-y-1 text-sm sm:col-span-2">
            <span>原文引句</span>
            <textarea
              required
              maxLength={1000}
              rows={3}
              value={quote}
              onChange={(event) => setQuote(event.target.value)}
              className="w-full rounded-md border bg-background p-2"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>目的地城市</span>
            <Input
              name="city"
              required
              maxLength={80}
              defaultValue={policy?.city}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>适用人员类别</span>
            <Input
              name="traveler"
              required
              maxLength={80}
              defaultValue={policy?.traveler}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>生效日</span>
            <Input
              type="date"
              name="startsOn"
              required
              defaultValue={policy?.startsOn}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>失效日（当天起失效，可留空）</span>
            <Input
              type="date"
              name="endsBefore"
              defaultValue={policy?.endsBefore ?? ''}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>常规上限（元/晚）</span>
            <Input
              name="amount"
              required
              type="number"
              min={0}
              max={21474836.47}
              step="0.01"
              defaultValue={policy && policy.amountFen / 100}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>预审批上限（元/晚，可留空）</span>
            <Input
              name="approved"
              type="number"
              min={0}
              max={21474836.47}
              step="0.01"
              defaultValue={
                policy?.approvedAmountFen == null
                  ? ''
                  : policy.approvedAmountFen / 100
              }
            />
          </label>
        </fieldset>
        {error && <RequestFailure title="审核未保存" failure={error} />}
        <Button type="submit" disabled={!source || busy}>
          {busy ? '保存中…' : '确认审核并启用'}
        </Button>
      </form>
    </section>
  );
}
