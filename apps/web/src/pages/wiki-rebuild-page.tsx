import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { WikiDraftForm } from '@/components/wiki-draft-form';
import { wikiApi, type WikiRebuildContext } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { wikiStudioHref } from '@/lib/wiki-navigation';

export function WikiRebuildPage() {
  const { id } = useParams<{ id: string }>();
  const actor = useWikiActor();
  return id ? <RebuildWorkspace key={`${id}:${actor.key}`} id={id} /> : null;
}

function RebuildWorkspace({ id }: { id: string }) {
  const [context, setContext] = useState<WikiRebuildContext>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [refresh, setRefresh] = useState(0);

  function reload() {
    setContext(undefined);
    setFailure(undefined);
    setRefresh((value) => value + 1);
  }

  useEffect(() => {
    const stop = new AbortController();
    wikiApi.rebuildContext(id, stop.signal).then(
      (result) => {
        if (!stop.signal.aborted) setContext(result);
      },
      (reason) => {
        if (!stop.signal.aborted) setFailure(requestFailure(reason));
      },
    );
    return () => stop.abort();
  }, [id, refresh]);

  return (
    <div className="max-w-3xl space-y-5">
      <Link
        to={wikiStudioHref(id)}
        className="text-sm text-primary hover:underline"
      >
        ← 返回知识页工作台
      </Link>
      <PageHeader
        eyebrow="知识手册 · 来源复核"
        title="用新版原文重建"
        description="在同一个知识页上生成一版待审核草稿。原地址、目录和历史保留，当前发布版不受影响。"
      />
      {context && (
        <WikiDraftForm rebuild={{ ...context, id, onRefresh: reload }} />
      )}
      {failure && (
        <RequestFailure
          title="无法开始重建"
          failure={failure}
          onRetry={reload}
        />
      )}
      {!context && !failure && (
        <p role="status" className="text-sm text-muted-foreground">
          正在核对编辑权限…
        </p>
      )}
    </div>
  );
}
