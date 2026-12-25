import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RequestFailure } from '@/components/request-failure';
import { request } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { formatDateTime } from '@/lib/format';

type SyncResult = {
  commit: string;
  imported: number;
  updated: number;
  withdrawn: number;
  unchanged: number;
  conflicts: string[];
};
type GitHubSource = {
  repository: string;
  directory: string;
  lastSyncAt: string | null;
  lastResult: SyncResult | null;
  editable: boolean;
};
const path = '/organization/github-markdown';

export function GitHubMarkdownSource() {
  const [source, setSource] = useState<GitHubSource | null>();
  const [repository, setRepository] = useState('');
  const [directory, setDirectory] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const load = async (signal?: AbortSignal) => {
    try {
      const data = await request<{ source: GitHubSource | null }>(path, {
        signal,
      });
      if (signal?.aborted) return;
      setSource(data.source);
      setRepository(data.source?.repository ?? '');
      setDirectory(data.source?.directory ?? '');
      setFailure(undefined);
    } catch (error) {
      if (!signal?.aborted) setFailure(requestFailure(error));
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await work();
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      setBusy(false);
    }
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void act(async () => {
      const result = await request<{ source: GitHubSource }>(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repository, directory }),
      });
      setSource(result.source);
      setEditing(false);
    });
  };
  const run = () =>
    void act(async () => {
      await request<SyncResult>(`${path}/sync`, { method: 'POST' });
      await load();
    });
  return (
    <div className="border-t border-border px-4 py-4 sm:px-5">
      <p className="text-xs text-muted-foreground">
        同步公开仓库默认分支的 Markdown。通过审核后，当前组织成员可查阅。
      </p>
      {source === undefined && !failure && (
        <p role="status" className="mt-3 text-sm">
          正在读取来源…
        </p>
      )}
      {(source === null || editing) && (
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={save}>
          <label className="text-xs">
            仓库
            <Input
              className="mt-1 w-60"
              placeholder="owner/repository"
              value={repository}
              onChange={(event) => setRepository(event.target.value)}
              required
              maxLength={160}
            />
          </label>
          <label className="text-xs">
            目录（可选）
            <Input
              className="mt-1 w-52"
              placeholder="docs/handbook"
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
              maxLength={300}
            />
          </label>
          <Button type="submit" size="sm" disabled={busy}>
            保存来源
          </Button>
          {editing && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              取消
            </Button>
          )}
        </form>
      )}
      {source && !editing && (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 break-words text-sm font-medium">
              {source.repository}
              {source.directory && ` / ${source.directory}`}
            </p>
            <div className="flex flex-wrap gap-2">
              {source.editable && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setRepository(source.repository);
                    setDirectory(source.directory);
                    setEditing(true);
                  }}
                >
                  编辑来源
                </Button>
              )}
              <Button size="sm" disabled={busy} onClick={run}>
                {busy ? '正在同步…' : '立即同步'}
              </Button>
            </div>
          </div>
          {source.lastResult && (
            <div
              className="mt-3 rounded-md bg-muted/50 px-3 py-2.5 text-xs"
              aria-live="polite"
            >
              <p>
                {formatDateTime(source.lastSyncAt)} ·{' '}
                <code>{source.lastResult.commit.slice(0, 8)}</code>
              </p>
              <p className="mt-1">
                新增 {source.lastResult.imported} · 更新{' '}
                {source.lastResult.updated} · 撤回 {source.lastResult.withdrawn}{' '}
                · 未变更 {source.lastResult.unchanged}
              </p>
              {source.lastResult.conflicts.length > 0 && (
                <p className="mt-1 break-words">
                  待处理 {source.lastResult.conflicts.join('、')}
                  。请先处理待审版或本地修改。
                </p>
              )}
              <Link className="mt-1 inline-block underline" to="/review">
                打开审核队列
              </Link>
            </div>
          )}
        </>
      )}
      {failure && (
        <div className="mt-3">
          <RequestFailure
            title="GitHub 同步操作未完成"
            failure={failure}
            onRefresh={() => load()}
            onRetry={source === undefined ? () => load() : undefined}
          />
        </div>
      )}
    </div>
  );
}
