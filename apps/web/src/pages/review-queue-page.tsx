import {
  documentReleaseApi,
  type ReleaseReviewItem,
} from '@/lib/document-release-api';
import { isMockEnabled } from '@/lib/mock-api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { RequestFailure } from '@/components/request-failure';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { FileSymbol } from '@/components/file-symbol';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ParseBadge } from '@/components/status-badges';
import { toast } from '@/components/toast';
import { documentsApi, type DocumentMeta } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';

export function ReviewQueuePage() {
  const [items, setItems] = useState<DocumentMeta[]>([]);
  const [releases, setReleases] = useState<ReleaseReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<RequestFailureInfo | null>(null);
  const [rejectTarget, setRejectTarget] = useState<DocumentMeta | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [acting, setActing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [result, pending] = await Promise.all([
        documentsApi.list({ status: 'PENDING_REVIEW', pageSize: 100 }),
        isMockEnabled() ? [] : documentReleaseApi.pending(),
      ]);
      setItems(result.items);
      setReleases(pending);
    } catch (e) {
      setError(requestFailure(e));
      setItems([]);
      setReleases([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const approve = async (doc: DocumentMeta) => {
    setActing(true);
    try {
      await documentsApi.review(doc.id, true);
      toast('已通过并发布');
      await load();
    } catch (e) {
      toast(requestFailure(e).message, 'error');
    } finally {
      setActing(false);
    }
  };

  const reject = async () => {
    if (!rejectTarget) return;
    setActing(true);
    try {
      await documentsApi.review(
        rejectTarget.id,
        false,
        rejectReason.trim() || undefined,
      );
      toast('已驳回');
      setRejectTarget(null);
      setRejectReason('');
      await load();
    } catch (e) {
      toast(requestFailure(e).message, 'error');
    } finally {
      setActing(false);
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow="Content review"
        title="审核队列"
        description="让每一份发布的知识，都值得团队信赖。"
        actions={
          <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800">
            {items.length + releases.length} 项待审核
          </span>
        }
      />

      {loading && (
        <div className="py-14 text-center text-[13px] text-muted-foreground/70">
          加载中…
        </div>
      )}
      {error && (
        <RequestFailure
          title="暂时无法加载审核队列"
          failure={error}
          onRetry={load}
          onRefresh={load}
        />
      )}
      {!loading && !error && items.length + releases.length === 0 && (
        <EmptyState
          icon="check"
          title="所有审核已处理"
          description="新提交的文档会出现在这里，审核通过后即可用于团队检索与问答。"
        />
      )}

      <div className="flex flex-col gap-2.5">
        {releases.map((revision) => (
          <div
            key={revision.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-background px-5 py-4"
          >
            <div>
              <h2 className="text-sm font-semibold">{revision.title}</h2>
              <p className="text-xs text-muted-foreground">
                换版审核 · v{revision.version} ·{' '}
                {formatDateTime(revision.submittedAt)}
              </p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link to={`/documents/${revision.id}#document-release`}>
                审核新版
              </Link>
            </Button>
          </div>
        ))}
        {items.map((doc) => (
          <div
            key={doc.id}
            className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-background px-5 py-5 transition-colors hover:border-input"
          >
            <FileSymbol fileName={doc.fileName} />
            <div className="min-w-[180px] flex-1">
              <Link
                to={`/documents/${doc.id}`}
                className="text-[14px] font-semibold hover:text-primary hover:underline"
              >
                {doc.title}
              </Link>
              <div className="text-[12px] text-muted-foreground/70">
                {doc.uploaderId} 提交于 {formatDateTime(doc.submittedAt)} ·{' '}
                {doc.category ?? '未分类'} · {formatBytes(doc.fileSize)} · v
                {doc.version}
              </div>
            </div>
            <ParseBadge status={doc.parseStatus} />
            <div className="flex shrink-0 gap-2">
              <Button
                variant="success"
                size="sm"
                disabled={acting}
                onClick={() => approve(doc)}
              >
                通过
              </Button>
              <Button
                variant="destructiveOutline"
                size="sm"
                disabled={acting}
                onClick={() => setRejectTarget(doc)}
              >
                驳回
              </Button>
            </div>
          </div>
        ))}
      </div>

      <Dialog
        open={!!rejectTarget}
        onOpenChange={(v) => {
          if (!v) setRejectTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div>
              <DialogTitle>驳回文档</DialogTitle>
              <DialogDescription className="mt-1">
                {rejectTarget?.title}
              </DialogDescription>
            </div>
          </DialogHeader>
          <Textarea
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="请填写驳回原因，将展示给提交人"
            className="min-h-[100px]"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={reject} disabled={acting}>
              {acting ? '提交中…' : '确认驳回'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
