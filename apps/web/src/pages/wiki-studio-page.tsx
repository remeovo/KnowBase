import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { WikiDraftEditor } from '@/components/wiki-draft-editor';
import { WikiDraftForm } from '@/components/wiki-draft-form';
import { WikiOwnershipForm } from '@/components/wiki-ownership-form';
import { WikiRevisionContent } from '@/components/wiki-revision-content';
import { WikiRelatedPages } from '@/components/wiki-related-pages';
import { WikiVersionHistory } from '@/components/wiki-version-history';
import {
  wikiApi,
  type WikiPage as WikiDocument,
  type WikiPageSummary,
  type WikiView,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  wikiDueReviewsHref,
  wikiReadingHref,
  wikiRebuildHref,
  wikiReviewScheduleHref,
  wikiStudioHref,
} from '@/lib/wiki-navigation';
import { useWikiActor } from '@/lib/use-wiki-actor';

export function WikiStudioPage() {
  const actor = useWikiActor();
  return <WikiStudio key={actor.key} admin={actor.admin} />;
}

function WikiStudio({ admin }: { admin: boolean }) {
  const [status, setStatus] = useState<WikiDocument['status']>('draft');
  const [before, setBefore] = useState<string>();
  const [page, setPage] = useState<{
    items: WikiPageSummary[];
    next: string | null;
  }>();
  const [error, setError] = useState<RequestFailureInfo>();

  useEffect(() => {
    const stop = new AbortController();
    wikiApi.list(status, before, stop.signal).then(
      (result) => {
        if (!stop.signal.aborted) setPage(result);
      },
      (reason) => {
        if (!stop.signal.aborted) setError(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [status, before]);

  function change(nextStatus: WikiDocument['status'], cursor?: string) {
    if (status === nextStatus && before === cursor) return;
    setPage(undefined);
    setError(undefined);
    setBefore(cursor);
    setStatus(nextStatus);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <PageHeader
          eyebrow="知识手册"
          title="编辑工作台"
          description="整理原文、撰写草稿和审核发布。这里的草稿不会出现在阅读目录。"
        />
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button asChild size="sm" variant="outline">
            <Link to={wikiDueReviewsHref}>到期复核</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/wiki/studio/source-reviews">来源复核待办</Link>
          </Button>
          {admin && (
            <Button asChild size="sm" variant="outline">
              <Link to="/wiki/studio/books">手册编排</Link>
            </Button>
          )}
          <Link to="/wiki" className="text-primary underline">
            返回阅读
          </Link>
        </div>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <WikiDraftForm />
        <section className="space-y-4 rounded-xl border border-border bg-card p-5">
          <h2 className="font-semibold">管理知识手册</h2>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={status === 'published' ? 'default' : 'outline'}
              size="sm"
              onClick={() => change('published')}
            >
              已发布
            </Button>
            <Button
              variant={status === 'draft' ? 'default' : 'outline'}
              size="sm"
              onClick={() => change('draft')}
            >
              {admin ? '待审核' : '我的草稿'}
            </Button>
          </div>
          {error && <RequestFailure title="无法加载知识页" failure={error} />}
          {!page && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              正在加载…
            </p>
          )}
          {page?.items.length === 0 && (
            <p className="text-sm text-muted-foreground">
              这页没有可见的主题页。
            </p>
          )}
          <ul className="divide-y divide-border">
            {page?.items.map(({ id, title }) => (
              <li key={id} className="py-3">
                <Link
                  className="text-sm font-medium text-primary hover:underline"
                  to={wikiStudioHref(id, status)}
                >
                  {title}
                </Link>
              </li>
            ))}
          </ul>
          {(before || page?.next) && (
            <div className="flex gap-2">
              {before && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => change(status)}
                >
                  回到首页
                </Button>
              )}
              {page?.next && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => change(status, page.next ?? undefined)}
                >
                  下一页
                </Button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function WikiStudioDetailPage() {
  const { id } = useParams<{ id: string }>();
  const actor = useWikiActor();
  return id ? (
    <WikiStudioDetail key={`${id}:${actor.key}`} id={id} admin={actor.admin} />
  ) : null;
}

function WikiStudioDetail({ id, admin }: { id: string; admin: boolean }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view: WikiView =
    requested === 'draft' || requested === 'published' ? requested : 'default';
  const [refresh, setRefresh] = useState(0);
  const queryKey = `${view}:${refresh}`;
  const [result, setResult] = useState<{
    key: string;
    page?: WikiDocument;
    error?: RequestFailureInfo;
  }>();
  const current = result?.key === queryKey ? result : undefined;
  const { page, error } = current ?? {};
  const [actionError, setActionError] = useState<RequestFailureInfo>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [showHistory, setShowHistory] = useState(false);
  const [showOwnership, setShowOwnership] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    const stop = new AbortController();
    wikiApi.get(id, view, stop.signal).then(
      (result) => {
        if (!stop.signal.aborted) setResult({ key: queryKey, page: result });
      },
      (reason) => {
        if (!stop.signal.aborted)
          setResult({ key: queryKey, error: requestFailure(reason) });
      },
    );
    return () => stop.abort();
  }, [id, view, queryKey]);

  function changed(next: WikiView, message: string) {
    if (!active.current) return;
    setNotice(message);
    setEditing(undefined);
    setActionError(undefined);
    setResult(undefined);
    if (next === view) {
      setRefresh((value) => value + 1);
    } else {
      setParams(next === 'default' ? {} : { view: next }, { replace: true });
    }
  }

  async function run(
    operation: () => Promise<unknown>,
    next: WikiView,
    message: string,
  ) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setActionError(undefined);
    try {
      await operation();
      changed(next, message);
    } catch (reason) {
      if (active.current) setActionError(requestFailure(reason));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const stateVersion = page?.stateVersion;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <Link to="/wiki/studio" className="text-primary underline">
          返回编辑工作台
        </Link>
        <Link to={wikiReadingHref(id)} className="text-primary underline">
          打开阅读版
        </Link>
      </div>
      {notice && (
        <p role="status" className="text-sm font-medium text-primary">
          {notice}
        </p>
      )}
      {actionError && (
        <RequestFailure
          title="未能完成知识页操作"
          failure={actionError}
          onRefresh={() => {
            setEditing(undefined);
            setActionError(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
      {error &&
        !(notice && view === 'default' && error.code === 'NOT_FOUND') && (
          <RequestFailure title="无法读取知识页" failure={error} />
        )}
      {!page && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取…
        </p>
      )}
      {page && (
        <>
          <PageHeader
            eyebrow={`${page.status === 'draft' ? '待审核草稿' : '已发布知识页'} · 第 ${page.revision} 版`}
            title={page.title}
            description={
              page.status === 'draft'
                ? '发布前请逐节核对原文。'
                : '每节都可跳转到引用的原文片段。'
            }
          />
          <div className="max-w-3xl">
            <WikiRevisionContent
              revision={page}
              showInputs={page.status === 'draft' && admin}
            />
            <div className="mt-3">
              <WikiRelatedPages pages={page.relatedPages} />
            </div>
          </div>
          {stateVersion !== undefined && page.status === 'published' && (
            <p className="text-sm text-muted-foreground">
              要修改此页，请在版本管理中打开草稿，或从此版开始修订。
            </p>
          )}
          {stateVersion !== undefined && editing === queryKey && (
            <WikiDraftEditor
              page={page}
              busy={busy}
              onCancel={() => setEditing(undefined)}
              onSave={(title, sections, links) => {
                void run(
                  () =>
                    links
                      ? wikiApi.edit(id, stateVersion, title, sections, links)
                      : wikiApi.edit(id, stateVersion, title, sections),
                  'draft',
                  '已保存为新草稿。',
                );
              }}
            />
          )}
          {admin &&
            stateVersion !== undefined &&
            page.status === 'draft' &&
            editing !== queryKey && (
              <WikiPublicationReview
                key={queryKey}
                busy={busy}
                onPublish={() => {
                  void run(
                    () => wikiApi.publish(id, stateVersion),
                    'published',
                    '已发布审核通过的版本。',
                  );
                }}
              />
            )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {page &&
          stateVersion !== undefined &&
          editing !== queryKey &&
          (page.status === 'published' && page.hasDraft ? (
            <Button size="sm" variant="outline" asChild>
              <Link to="?view=draft">打开草稿</Link>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setShowOwnership(false);
                setEditing(queryKey);
              }}
            >
              {page.status === 'draft' ? '编辑草稿' : '从发布版创建草稿'}
            </Button>
          ))}
        {(stateVersion !== undefined || (admin && error)) && (
          <Button
            size="sm"
            variant="outline"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((value) => !value)}
          >
            版本管理
          </Button>
        )}
        {editing !== queryKey &&
          (stateVersion !== undefined || error?.code === 'NOT_FOUND') && (
            <Button size="sm" variant="outline" asChild>
              <Link to={wikiRebuildHref(id)}>用新版原文重建</Link>
            </Button>
          )}
        {page?.status === 'published' &&
          stateVersion !== undefined &&
          editing !== queryKey && (
            <Button size="sm" variant="outline" asChild>
              <Link to={wikiReviewScheduleHref(id)}>复核计划</Link>
            </Button>
          )}
        {admin &&
          editing !== queryKey &&
          (page || error?.code === 'NOT_FOUND') && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              aria-expanded={showOwnership}
              onClick={() => setShowOwnership((value) => !value)}
            >
              负责人交接
            </Button>
          )}
      </div>
      {admin && showOwnership && (
        <WikiOwnershipForm
          key={queryKey}
          id={id}
          busy={busy}
          onTransfer={(version, username) => {
            void run(
              () => wikiApi.transferOwnership(id, version, username),
              view,
              '已交接负责人，发布和草稿版本保持不变。',
            );
          }}
        />
      )}
      {showHistory && (stateVersion !== undefined || (admin && error)) && (
        <WikiVersionHistory
          key={queryKey}
          id={id}
          admin={admin}
          view={page?.status}
          onChange={changed}
        />
      )}
    </div>
  );
}

function WikiPublicationReview({
  busy,
  onPublish,
}: {
  busy: boolean;
  onPublish: () => void;
}) {
  const [checked, setChecked] = useState(false);
  return (
    <section className="max-w-3xl space-y-3 rounded-xl border border-border bg-secondary/60 p-5">
      <h2 className="font-semibold">审核发布</h2>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(event) => setChecked(event.target.checked)}
        />
        已逐节核对结论与原文
      </label>
      <Button
        disabled={!checked || busy}
        onClick={() => {
          setChecked(false);
          onPublish();
        }}
      >
        发布知识页
      </Button>
    </section>
  );
}
