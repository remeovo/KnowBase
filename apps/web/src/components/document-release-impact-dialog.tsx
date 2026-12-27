import { Link } from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { RequestFailureInfo } from '@/lib/api-error';
import type { DocumentReleaseImpact } from '@/lib/document-release-api';
import { wikiReadingHref } from '@/lib/wiki-navigation';

export function DocumentReleaseImpactDialog({
  preview,
  failure,
  busy,
  onClose,
  onReturnFocus,
  onRetry,
  onRefresh,
  onConfirm,
}: {
  preview?: DocumentReleaseImpact;
  failure?: RequestFailureInfo;
  busy: boolean;
  onClose: () => void;
  onReturnFocus: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader className="block space-y-1.5">
          <DialogTitle>新版发布影响</DialogTitle>
          <DialogDescription>
            {preview
              ? `以下知识页仍依赖 v${preview.baseVersion}。v${preview.version} 的索引生效后，这些页面需要复核。`
              : '检查当前发布版有哪些知识页依赖。'}
          </DialogDescription>
        </DialogHeader>
        {preview && (
          <div className="min-w-0 overflow-hidden rounded-lg border">
            <ul
              className="max-h-56 divide-y overflow-y-auto"
              aria-label="受影响的知识页"
            >
              {preview.pages.map(({ id, title, revision }) => (
                <li
                  key={id}
                  className="flex items-baseline justify-between gap-4 px-3 py-2.5 text-sm"
                >
                  <Link
                    className="min-w-0 break-words font-medium text-primary hover:underline focus-visible:underline"
                    to={wikiReadingHref(id)}
                  >
                    {title}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    版本 {revision}
                  </span>
                </li>
              ))}
            </ul>
            {preview.hasMore && (
              <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                此处展示部分页面。新版生效后，可在「来源复核待办」查看待处理页面。
              </p>
            )}
          </div>
        )}
        {busy ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在检查影响…
          </p>
        ) : (
          failure && (
            <RequestFailure
              title="暂时无法检查影响"
              failure={failure}
              onRetry={onRetry}
              onRefresh={onRefresh}
            />
          )
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            返回审核
          </Button>
          {preview && (
            <Button onClick={onConfirm} disabled={busy}>
              继续构建索引
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
