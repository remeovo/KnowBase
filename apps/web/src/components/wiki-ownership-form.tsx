import { useEffect, useState } from 'react';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { wikiApi, type WikiOwner } from '@/lib/api';
import { requestFailure } from '@/lib/api-error';

export function WikiOwnershipForm({
  id,
  busy,
  onTransfer,
}: {
  id: string;
  busy: boolean;
  onTransfer: (stateVersion: number, username: string) => void;
}) {
  const [result, setResult] = useState<
    { owner: WikiOwner } | { failure: ReturnType<typeof requestFailure> }
  >();
  const [refresh, setRefresh] = useState(0);
  const [username, setUsername] = useState('');

  useEffect(() => {
    const stop = new AbortController();
    wikiApi.ownership(id, stop.signal).then(
      (owner) => {
        if (!stop.signal.aborted) setResult({ owner });
      },
      (reason) => {
        if (!stop.signal.aborted)
          setResult({ failure: requestFailure(reason) });
      },
    );
    return () => stop.abort();
  }, [id, refresh]);

  const owner = result && 'owner' in result ? result.owner : undefined;
  const recipient = username.trim();
  return (
    <section className="max-w-3xl space-y-3 border-l-2 border-primary/40 bg-muted/40 p-4">
      <h2 className="font-semibold">负责人交接</h2>
      <p className="text-sm text-muted-foreground">
        交接会更换此页的编辑负责人，不修改任何版本，也不授予原文访问权限。
      </p>
      {!result && (
        <p role="status" className="text-sm">
          正在加载负责人…
        </p>
      )}
      {result && 'failure' in result && (
        <RequestFailure
          title="无法读取负责人"
          failure={result.failure}
          onRetry={() => {
            setResult(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
      {owner && (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && recipient && recipient !== owner.username)
              onTransfer(owner.stateVersion, recipient);
          }}
        >
          <p className="text-sm">
            当前负责人：<strong>{owner.displayName}</strong>（{owner.username}）
            {!owner.active && ' · 账号已停用'}
          </p>
          <label className="block max-w-xs space-y-1 text-sm">
            <span>接手人用户名</span>
            <input
              className="w-full rounded-md border border-input bg-background px-3 py-2"
              placeholder="填写在用账号的准确用户名"
              maxLength={128}
              required
              disabled={busy}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <Button
            size="sm"
            disabled={busy || !recipient || recipient === owner.username}
          >
            确认交接
          </Button>
        </form>
      )}
    </section>
  );
}
