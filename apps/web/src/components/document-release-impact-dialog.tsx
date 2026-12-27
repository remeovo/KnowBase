import { useEffect, useRef, useState } from 'react';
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
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  documentReleaseApi,
  type DocumentReleaseImpact,
  type WikiReleaseSelection,
} from '@/lib/document-release-api';
import { wikiReadingHref } from '@/lib/wiki-navigation';

export function DocumentReleaseImpactDialog({
  documentId,
  contentId,
  preview,
  failure,
  busy,
  onClose,
  onReturnFocus,
  onRetry,
  onRefresh,
  onConfirm,
}: {
  documentId: string;
  contentId: string;
  preview?: DocumentReleaseImpact;
  failure?: RequestFailureInfo;
  busy: boolean;
  onClose: () => void;
  onReturnFocus: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onConfirm: (selected: WikiReleaseSelection[]) => void;
}) {
  const storageKey = `knowbase.release-impact.${contentId}`;
  const [selected, setSelected] = useState<WikiReleaseSelection[]>(() => {
    const raw = sessionStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as WikiReleaseSelection[]) : [];
  });
  useEffect(() => {
    sessionStorage.removeItem(storageKey);
  }, [storageKey]);
  const [more, setMore] =
    useState<Pick<DocumentReleaseImpact, 'pages' | 'next'>>();
  const [pageFailure, setPageFailure] = useState<RequestFailureInfo>();
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  useEffect(() => () => pageRequest.current?.abort(), []);

  const pages = [...(preview?.pages ?? []), ...(more?.pages ?? [])];
  const next = more ? more.next : preview?.next;
  const selections = selected.filter((item) => {
    const page = pages.find(({ id }) => id === item.pageId);
    return (
      !page ||
      (!page.hasDraft &&
        page.stateVersion === item.stateVersion &&
        page.revision === item.revision)
    );
  });
  const atLimit = Boolean(
    preview && selections.length >= preview.maxSelections,
  );

  async function loadMore() {
    if (!next || pageRequest.current) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setPageFailure(undefined);
    try {
      const result = await documentReleaseApi.impact(
        documentId,
        contentId,
        controller.signal,
        next,
      );
      if (!controller.signal.aborted) {
        setMore({
          pages: [...(more?.pages ?? []), ...result.pages],
          next: result.next,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) setPageFailure(requestFailure(error));
    } finally {
      pageRequest.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader className="block space-y-1.5">
          <DialogTitle>新版发布影响</DialogTitle>
          <DialogDescription>
            {preview
              ? pages.length
                ? `以下知识页依赖 v${preview.baseVersion}。确认并发布 v${preview.version} 后，为选中的知识页生成待审核草稿。`
                : `未发现依赖 v${preview.baseVersion} 的可见知识页。确认后开始构建 v${preview.version} 的索引。`
              : '正在核对当前发布版的知识页依赖。'}
          </DialogDescription>
        </DialogHeader>
        {pages.length > 0 && (
          <div className="min-w-0 overflow-hidden rounded-lg border">
            <ul
              className="max-h-64 divide-y overflow-y-auto"
              aria-label="受影响的知识页"
            >
              {pages.map(({ id, title, revision, stateVersion, hasDraft }) => {
                const checked = selections.some(({ pageId }) => pageId === id);
                return (
                  <li
                    key={id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0 flex-1 basis-36">
                      <p className="break-words font-medium">{title}</p>
                      <p className="mt-0.5 flex gap-2 text-xs text-muted-foreground">
                        <span>版本 {revision}</span>
                        <Link
                          className="text-primary hover:underline focus-visible:underline"
                          to={wikiReadingHref(id)}
                          aria-label={`查看${title}`}
                          onClick={() =>
                            sessionStorage.setItem(
                              storageKey,
                              JSON.stringify(selections),
                            )
                          }
                        >
                          查看
                        </Link>
                      </p>
                    </div>
                    {hasDraft ? (
                      <span className="text-xs text-muted-foreground">
                        已有草稿
                      </span>
                    ) : (
                      <label className="inline-flex items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          aria-label={`为${title}生成更新草稿`}
                          checked={checked}
                          disabled={busy || (!checked && atLimit)}
                          onChange={(event) =>
                            setSelected(
                              event.target.checked
                                ? [
                                    ...selections,
                                    { pageId: id, revision, stateVersion },
                                  ]
                                : selections.filter(
                                    ({ pageId }) => pageId !== id,
                                  ),
                            )
                          }
                        />
                        生成更新草稿
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
            {next && !pageFailure && (
              <div className="border-t px-3 py-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? '正在加载…' : '查看更多知识页'}
                </Button>
              </div>
            )}
          </div>
        )}
        {pageFailure && (
          <RequestFailure
            title="无法加载更多知识页"
            failure={pageFailure}
            onRetry={() => void loadMore()}
            onRefresh={onRefresh}
          />
        )}
        {busy && (
          <p role="status" className="text-sm text-muted-foreground">
            正在检查影响…
          </p>
        )}
        {!busy && failure && (
          <RequestFailure
            title="暂时无法检查影响"
            failure={failure}
            onRetry={onRetry}
            onRefresh={onRefresh}
          />
        )}
        <DialogFooter className="flex-wrap items-center">
          {pages.length > 0 && (
            <p className="mr-auto text-xs text-muted-foreground" role="status">
              {atLimit
                ? `本次已选满 ${selections.length} 篇`
                : `已选 ${selections.length} 篇生成更新草稿`}
            </p>
          )}
          <Button variant="outline" onClick={onClose} disabled={busy}>
            返回审核
          </Button>
          {preview && (
            <Button onClick={() => onConfirm(selections)} disabled={busy}>
              确认并构建索引
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
