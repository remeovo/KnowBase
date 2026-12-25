import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  answerApi,
  answerFeedbackApi,
  searchApi,
  type AnswerResult,
  type FeedbackCase,
  type FeedbackCause,
  type HybridSearchResult,
} from '@/lib/api';
import { sourceHref } from '@/lib/source-href';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { RequestFailure } from './request-failure';
import { FeedbackSourceList } from './feedback-source-list';
import { FeedbackRegressionExport } from './feedback-regression-export';

const causes: Record<FeedbackCause, string> = {
  materials: '资料缺失或过期',
  ingestion: '解析或分块遗漏',
  retrieval: '检索或重排漏选',
  generation: '答案未正确使用证据',
  unknown: '证据不足',
};

export function FeedbackInvestigation({
  item,
  onUpdate,
}: {
  item: FeedbackCase;
  onUpdate: (item: FeedbackCase) => void;
}) {
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [search, setSearch] = useState<HybridSearchResult>();
  const [answer, setAnswer] = useState<AnswerResult>();

  async function run(action: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    setFailure(undefined);
    try {
      await work();
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      setBusy('');
    }
  }

  function diagnose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const repair = String(form.get('repair')).trim();
    if (!repair) return;
    void run('diagnose', async () =>
      onUpdate(
        await answerFeedbackApi.diagnose(item.id, {
          revision: item.revision,
          cause: form.get('cause') as FeedbackCause,
          repair,
        }),
      ),
    );
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const receipt = answer?.feedbackReceipt;
    const note = String(form.get('verification')).trim();
    if (!receipt || !note || form.get('confirmed') !== 'on') return;
    void run('verify', async () =>
      onUpdate(
        await answerFeedbackApi.verify(item.id, {
          revision: item.revision,
          receipt,
          note,
        }),
      ),
    );
  }

  return (
    <article
      className="space-y-4 rounded-lg border border-border bg-background p-5"
      aria-label="反馈详情"
    >
      <div className="space-y-1">
        <h2 className="break-words text-lg font-semibold">
          {item.question}
        </h2>
        {item.note && (
          <p className="whitespace-pre-wrap break-words text-sm">
            {item.note}
          </p>
        )}
        <p className="break-all text-xs text-muted-foreground">
          请求 {item.requestId} · Top {item.topK}
          {item.sourceId ? ` · 引用 [${item.sourceId}]` : ''}
        </p>
      </div>
      <section className="space-y-2">
        <h3 className="font-medium">原回答引用</h3>
        <FeedbackSourceList sources={item.sources} />
      </section>
      {item.verifiedAt && item.cause && (
        <section className="space-y-2 border-t border-border pt-4">
          <h3 className="font-medium">归因与修复</h3>
          <p className="text-sm text-muted-foreground">
            {causes[item.cause]}
          </p>
          <p className="whitespace-pre-wrap break-words text-sm">
            {item.repair}
          </p>
        </section>
      )}
      {item.verifiedAt ? (
        <section className="space-y-2">
          <h3 className="font-medium">复验结论</h3>
          <p className="whitespace-pre-wrap break-words text-sm">
            {item.verificationNote}
          </p>
          <p className="break-all text-xs text-muted-foreground">
            复验请求 {item.recheckRequestId}
          </p>
          <FeedbackSourceList sources={item.recheckSources ?? []} />
        </section>
      ) : (
        <>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">当前检索结果</h3>
              <Button
                variant="outline"
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run('search', async () => {
                    setSearch(undefined);
                    setSearch(
                      await searchApi.hybrid(item.question, item.topK),
                    );
                  })
                }
              >
                {busy === 'search' ? '正在检索…' : '检查当前检索'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              按维护者当前权限显示混合检索的最终结果。
            </p>
            {search &&
              (search.items.length ? (
                <ol className="space-y-2">
                  {search.items.map((candidate, index) => (
                    <li
                      key={
                        candidate.chunkId ??
                        `${candidate.documentId}-${index}`
                      }
                      className="rounded-md border border-border p-3 text-sm"
                    >
                      <Link
                        className="underline"
                        to={sourceHref(
                          candidate.documentId,
                          candidate.documentVersion,
                          candidate.sourceReference,
                        )}
                      >
                        {index + 1}. {candidate.title}
                      </Link>
                      <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                        {candidate.content}
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">
                  当前没有命中的片段。
                </p>
              ))}
          </section>
          <form
            className="space-y-2 border-t border-border pt-4"
            onSubmit={diagnose}
            aria-label="归因与修复"
          >
            <label className="block text-sm">
              问题归因
              <select
                defaultValue={item.cause ?? 'unknown'}
                name="cause"
                className="ml-2 rounded-md border border-input bg-background p-1"
              >
                {Object.entries(causes).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              归因依据和修复记录
              <Textarea
                name="repair"
                defaultValue={item.repair ?? ''}
                required
                maxLength={2000}
              />
            </label>
            <Button type="submit" size="sm" disabled={!!busy}>
              {busy === 'diagnose' ? '正在保存…' : '保存归因与修复'}
            </Button>
          </form>
          {item.diagnosedAt && (
            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="font-medium">复验原问题</h3>
              <p className="text-xs text-muted-foreground">
                复验按维护者当前权限，使用原问句和 Top {item.topK}{' '}
                发起一次问答。
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run('answer', async () => {
                    setAnswer(undefined);
                    setAnswer(
                      await answerApi.answer(item.question, item.topK),
                    );
                  })
                }
              >
                {busy === 'answer' ? '正在复验…' : '按原问题复验'}
              </Button>
              {answer && (
                <>
                  <p className="whitespace-pre-wrap break-words rounded-md bg-secondary p-3 text-sm">
                    {answer.answer}
                  </p>
                  <FeedbackSourceList
                    sources={answer.citations.flatMap(
                      ({
                        sourceReference,
                        sourceType,
                        sourceId,
                        documentId,
                      }) =>
                        sourceReference && sourceType !== 'graph'
                          ? [{ sourceReference, sourceId, documentId }]
                          : [],
                    )}
                  />
                  <form
                    className="space-y-2"
                    onSubmit={verify}
                    aria-label="确认复验"
                  >
                    <label className="flex gap-2 text-sm">
                      <input type="checkbox" name="confirmed" required />
                      我已核对回答与引用，问题已修复
                    </label>
                    <label className="block text-sm">
                      复验结论
                      <Textarea
                        name="verification"
                        required
                        maxLength={2000}
                      />
                    </label>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!!busy || !answer.feedbackReceipt}
                    >
                      保存复验结果
                    </Button>
                  </form>
                </>
              )}
            </section>
          )}
        </>
      )}
      {item.regressionAddedAt && item.verifiedAt && (
        <>
          <FeedbackRegressionExport item={item} template="revision" />
          <FeedbackRegressionExport item={item} template="permission" />
        </>
      )}
      {failure && (
        <RequestFailure title="无法完成此次操作" failure={failure} />
      )}
    </article>
  );
}
