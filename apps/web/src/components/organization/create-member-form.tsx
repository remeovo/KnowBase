import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { organizationApi, type OrganizationTeam } from '@/lib/api';
import { ApiError, requestFailure } from '@/lib/api-error';

const field = 'h-9 min-w-0 rounded-md border bg-background px-2 text-sm';

export function CreateMemberForm({
  teams,
  onCreated,
  onCancel,
}: {
  teams: OrganizationTeam[];
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    if (new TextEncoder().encode(password).length > 72) {
      setFailure('密码最多 72 个 UTF-8 字节。');
      return;
    }
    setBusy(true);
    setFailure('');
    try {
      const member = await organizationApi.createMember({
        username: String(form.get('username') ?? '').trim(),
        displayName: String(form.get('displayName') ?? '').trim(),
        team: String(form.get('team') ?? '') || undefined,
        role: 'MEMBER',
        password,
      });
      onCreated(member.id);
    } catch (error) {
      setFailure(
        error instanceof ApiError && error.status === 409
          ? '用户名已存在。'
          : requestFailure(error).message,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      aria-label="创建账号"
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(event) => void create(event)}
    >
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-medium">
          用户名
          <input
            name="username"
            required
            maxLength={128}
            autoComplete="off"
            className={field}
          />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          显示名称
          <input
            name="displayName"
            required
            maxLength={255}
            className={field}
          />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          初始密码
          <input
            name="password"
            type="password"
            required
            minLength={8}
            maxLength={72}
            autoComplete="new-password"
            className={field}
          />
        </label>
        <label className="grid gap-1 text-xs font-medium">
          所属团队
          <select name="team" className={field}>
            <option value="">未分配团队</option>
            {teams.map(({ name }) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? '正在创建…' : '创建成员账号'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
      </div>
      {failure && (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
    </form>
  );
}
