import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { organizationApi, type OrganizationMember } from '@/lib/api';
import { requestFailure } from '@/lib/api-error';

export function AddExistingMember({
  onAdded,
  onCancel,
}: {
  onAdded: (member: OrganizationMember) => void;
  onCancel: () => void;
}) {
  const [username, setUsername] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || pending) return;
    setPending(true);
    setFailure('');
    try {
      onAdded(await organizationApi.addMember(username.trim()));
    } catch (error) {
      setFailure(requestFailure(error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      className="space-y-3 rounded-lg border p-3"
      aria-label="添加已有账号"
      onSubmit={(event) => void add(event)}
    >
      <label className="grid max-w-sm gap-1 text-xs font-medium">
        已有账号的用户名
        <input
          autoComplete="off"
          maxLength={128}
          required
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || !username.trim()}>
          加入当前组织
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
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
