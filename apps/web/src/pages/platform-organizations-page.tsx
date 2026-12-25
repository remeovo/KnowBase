import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useOutletContext } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { workspaceApi, type AuthUser } from '@/lib/api';
import { requestFailure } from '@/lib/api-error';

export function PlatformOrganizationsPage() {
  const user = useOutletContext<AuthUser | null>();
  return user?.superAdmin ? (
    <Organizations />
  ) : (
    <Navigate to="/dashboard" replace />
  );
}

function Organizations() {
  const [organizations, setOrganizations] =
    useState<{ id: string; name: string }[]>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void workspaceApi
      .organizations(controller.signal)
      .then(setOrganizations, (error) => {
        if (!controller.signal.aborted)
          setFailure(requestFailure(error).message);
      });
    return () => controller.abort();
  }, []);
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const administrator = String(data.get('administrator') ?? '').trim();
    if (!name || !administrator || busy) return;
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const organization = await workspaceApi.createOrganization(
        name,
        administrator,
      );
      setOrganizations((current) =>
        [...(current ?? []), organization].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      setNotice(`已创建「${name}」，首任管理员为 ${administrator}。`);
      form.reset();
    } catch (error) {
      setFailure(requestFailure(error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="平台管理"
        title="组织空间"
        description="创建组织并指定负责管理成员的第一个账号。"
      />
      <form
        onSubmit={(event) => void create(event)}
        className="space-y-4 rounded-xl border p-5"
      >
        <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 text-sm">
            组织名称
            <input
              required
              maxLength={128}
              name="name"
              className="h-9 rounded-md border bg-background px-3"
            />
          </label>
          <label className="grid gap-2 text-sm">
            首任管理员用户名
            <input
              required
              maxLength={128}
              name="administrator"
              className="h-9 rounded-md border bg-background px-3"
            />
          </label>
        </fieldset>
        <Button size="sm" type="submit" disabled={busy || !organizations}>
          {busy ? '正在创建…' : '创建组织'}
        </Button>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
      </form>
      {organizations && (
        <section className="rounded-xl border p-5">
          <h2 className="font-semibold">已有组织</h2>
          <ul className="mt-2 divide-y">
            {organizations.map(({ id, name }) => (
              <li key={id} className="py-3 text-sm">
                {name}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
