import { useCallback, useEffect, useRef, useState } from 'react';
import { DocumentReleaseDialog } from '@/components/document-release-dialog';
import { DocumentReleaseImpactDialog } from '@/components/document-release-impact-dialog';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/toast';
import type { DocumentDetail } from '@/lib/api';
import {
  documentReleaseApi,
  type DocumentRelease,
  type DocumentReleaseImpact,
  type WikiReleaseSelection,
} from '@/lib/document-release-api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

const stateLabel = {
  DRAFT: '待提交',
  PENDING_REVIEW: '待审核',
  REJECTED: '已驳回',
  BUILDING: '准备发布',
};
const indexLabel = { search: '全文', rag: '语义', kg: '图谱' };

type ImpactDialogState = { contentId: string } & (
  { preview: DocumentReleaseImpact } | { failure: RequestFailureInfo }
);

export function DocumentReleasePanel({
  doc,
  admin,
  onRefresh,
}: {
  doc: DocumentDetail;
  admin: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [release, setRelease] = useState<DocumentRelease | null>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [dialog, setDialog] = useState<
    'edit' | 'preview' | 'reject' | ImpactDialogState
  >();
  const [busy, setBusy] = useState(false);
  const impactRequest = useRef<AbortController | null>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const impact =
    typeof dialog === 'object' &&
    release?.state === 'PENDING_REVIEW' &&
    dialog.contentId === release.contentId
      ? dialog
      : undefined;
  const dialogOpen = typeof dialog === 'string' || Boolean(impact);
  useEffect(() => () => impactRequest.current?.abort(), [doc.id]);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await documentReleaseApi.read(doc.id, signal);
        if (signal?.aborted) return;
        setRelease(next);
        setFailure(undefined);
        return next;
      } catch (error) {
        if (!signal?.aborted) setFailure(requestFailure(error));
      }
    },
    [doc.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (
      !release ||
      !['BUILDING', 'PENDING_REVIEW'].includes(release.state) ||
      busy ||
      dialogOpen
    )
      return;
    const controller = new AbortController();
    const poll = async () => {
      const next = await load(controller.signal);
      if (controller.signal.aborted) return;
      if (next === null) await onRefresh();
      else timer = window.setTimeout(() => void poll(), 3000);
    };
    let timer = window.setTimeout(() => void poll(), 3000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [release?.state, busy, dialogOpen, load, onRefresh]);

  const action = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await work();
      toast(success);
      await load();
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => {
    if ((await load()) === null) await onRefresh();
  };
  const approve = (contentId: string, wikiDrafts: WikiReleaseSelection[]) =>
    action(
      () =>
        documentReleaseApi.review(
          doc.id,
          contentId,
          true,
          undefined,
          wikiDrafts,
        ),
      '审核通过，开始构建新版索引',
    );

  const checkImpact = async (contentId: string) => {
    if (impactRequest.current && !impactRequest.current.signal.aborted) return;
    const controller = new AbortController();
    impactRequest.current = controller;
    setBusy(true);
    try {
      const preview = await documentReleaseApi.impact(
        doc.id,
        contentId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDialog({ contentId, preview });
    } catch (error) {
      if (!controller.signal.aborted) {
        setDialog({ contentId, failure: requestFailure(error) });
      }
    } finally {
      if (impactRequest.current === controller) {
        impactRequest.current = null;
        setBusy(false);
      }
    }
  };
  const editable =
    release === null ||
    release?.state === 'DRAFT' ||
    release?.state === 'REJECTED';
  const canDiscard = release && (release.state !== 'BUILDING' || admin);

  return (
    <section
      id="document-release"
      aria-label="文档换版"
      className="col-span-full rounded-xl border bg-card p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">文档换版</h2>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-emerald-500/10 px-2 py-1 font-medium text-emerald-800 dark:text-emerald-300">
              当前发布 · v{doc.version}
            </span>
            {release && (
              <span className="rounded-md border px-2 py-1">
                新版 v{release.version} · {stateLabel[release.state]}
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable && (
            <Button size="sm" onClick={() => setDialog('edit')} disabled={busy}>
              {release ? '编辑新版' : '编辑正文'}
            </Button>
          )}
          {release && !editable && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDialog('preview')}
              disabled={busy}
            >
              查看新版
            </Button>
          )}
          {admin && (
            <Button
              size="sm"
              variant="destructiveOutline"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    '撤回当前发布版本？撤回后成员将无法检索此文档，新版也会停止发布。',
                  )
                )
                  void action(async () => {
                    await documentReleaseApi.withdraw(doc.id, doc.version);
                    await onRefresh();
                  }, '已撤回发布');
              }}
            >
              撤回发布
            </Button>
          )}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        新版审核并完成索引前，搜索和问答继续使用当前发布版。
      </p>
      {release?.state === 'REJECTED' && (
        <p className="mt-2 text-sm">驳回原因 · {release.rejectionReason}</p>
      )}
      {release?.state === 'BUILDING' && (
        <ul
          className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs"
          aria-label="索引进度"
        >
          {Object.entries(indexLabel).map(([key, label]) => {
            const pipeline = key as keyof typeof indexLabel;
            const status = release.failedPipelines.includes(pipeline)
              ? '失败'
              : release.readyPipelines.includes(pipeline)
                ? '就绪'
                : '处理中';
            return (
              <li key={pipeline}>
                {label} · {status}
              </li>
            );
          })}
        </ul>
      )}
      {release && (
        <div className="mt-3 flex flex-wrap gap-2">
          {editable && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void action(
                  () =>
                    documentReleaseApi.change(
                      doc.id,
                      'submit',
                      release.contentId,
                    ),
                  '新版已提交审核',
                )
              }
            >
              提交新版审核
            </Button>
          )}
          {admin && release.state === 'PENDING_REVIEW' && (
            <>
              <Button
                size="sm"
                variant="success"
                ref={approveButton}
                disabled={busy}
                onClick={() => void checkImpact(release.contentId)}
              >
                {busy && impactRequest.current
                  ? '正在检查影响…'
                  : '通过并构建索引'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setDialog('reject')}
              >
                驳回新版
              </Button>
            </>
          )}
          {admin && release.state === 'BUILDING' && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void action(
                  () =>
                    documentReleaseApi.change(
                      doc.id,
                      'retry',
                      release.contentId,
                    ),
                  '已提交重试',
                )
              }
            >
              重试索引
            </Button>
          )}
          {canDiscard && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm('放弃待发布新版？当前发布版会继续使用。'))
                  void action(
                    () =>
                      documentReleaseApi.change(
                        doc.id,
                        'discard',
                        release.contentId,
                      ),
                    '已放弃新版',
                  );
              }}
            >
              放弃新版
            </Button>
          )}
        </div>
      )}
      {failure && (
        <div className="mt-3">
          <RequestFailure
            title="暂时无法更新换版状态"
            failure={failure}
            onRetry={refresh}
            onRefresh={refresh}
          />
        </div>
      )}
      {dialog === 'edit' && (
        <DocumentReleaseDialog
          title="编辑新版正文"
          description={`当前发布版 v${doc.version} 继续提供检索。`}
          label="新版正文"
          initial={release?.markdown ?? doc.content?.markdown ?? ''}
          onClose={() => setDialog(undefined)}
          onSave={async (markdown) => {
            await documentReleaseApi.save(
              doc.id,
              doc.version,
              markdown,
              release?.contentId,
            );
            toast('已保存新版草稿');
            await load();
          }}
        />
      )}
      {dialog === 'preview' && release && (
        <DocumentReleaseDialog
          title={`新版 v${release.version} 正文`}
          description="以下正文仅供换版审核。"
          label="新版正文"
          initial={release.markdown}
          readOnly
          onClose={() => setDialog(undefined)}
        />
      )}
      {impact && (
        <DocumentReleaseImpactDialog
          key={impact.contentId}
          documentId={doc.id}
          contentId={impact.contentId}
          preview={'preview' in impact ? impact.preview : undefined}
          failure={'failure' in impact ? impact.failure : undefined}
          busy={busy}
          onClose={() => setDialog(undefined)}
          onReturnFocus={() => approveButton.current?.focus()}
          onRetry={() => void checkImpact(impact.contentId)}
          onRefresh={() => {
            setDialog(undefined);
            void refresh();
          }}
          onConfirm={(selected) => {
            setDialog(undefined);
            void approve(impact.contentId, selected);
          }}
        />
      )}
      {dialog === 'reject' && release && (
        <DocumentReleaseDialog
          title="驳回新版"
          description="提交人可以修改草稿后再次送审。"
          label="驳回原因"
          initial=""
          onClose={() => setDialog(undefined)}
          onSave={async (reason) => {
            await documentReleaseApi.review(
              doc.id,
              release.contentId,
              false,
              reason,
            );
            toast('已驳回新版');
            await load();
          }}
        />
      )}
    </section>
  );
}
