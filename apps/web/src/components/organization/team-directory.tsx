import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  organizationApi,
  type OrganizationMember,
  type OrganizationTeam,
} from '@/lib/api';
import { ApiError, requestFailure } from '@/lib/api-error';
import { cn } from '@/lib/utils';

export function TeamDirectory({
  teams,
  members,
  selected,
  onSelect,
  onCreated,
}: {
  teams: OrganizationTeam[];
  members: OrganizationMember[];
  selected: string | null | undefined;
  onSelect: (team: string | null | undefined) => void;
  onCreated: (team: OrganizationTeam) => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const counts = new Map<string | null, number>();
  for (const member of members)
    counts.set(member.team, (counts.get(member.team) ?? 0) + 1);
  const choices = [
    { name: '全部账号', value: undefined, count: members.length },
    ...teams.map(({ name }) => ({
      name,
      value: name,
      count: counts.get(name) ?? 0,
    })),
    { name: '未分配团队', value: null, count: counts.get(null) ?? 0 },
  ];
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setFailure('');
    try {
      onCreated(await organizationApi.createTeam(name.trim()));
      setName('');
    } catch (error) {
      setFailure(
        error instanceof ApiError && error.status === 409
          ? '这个团队名称已存在。'
          : requestFailure(error).message,
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-label="团队目录" className="rounded-xl border p-4">
      <h2 className="font-semibold">团队</h2>
      <div className="mt-3 max-h-72 space-y-1 overflow-y-auto">
        {choices.map(({ name, value, count }) => (
          <button
            key={
              value === undefined
                ? 'all'
                : value === null
                  ? 'unassigned'
                  : `team:${value}`
            }
            type="button"
            aria-pressed={selected === value}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-secondary',
              selected === value && 'bg-secondary font-semibold',
            )}
            onClick={() => onSelect(value)}
          >
            <span className="break-all">{name}</span>
            <span className="tabular-nums text-muted-foreground">{count}</span>
          </button>
        ))}
      </div>
      <form
        onSubmit={(event) => void create(event)}
        className="mt-4 space-y-2 border-t pt-4"
      >
        <label htmlFor="organization-team-name" className="text-xs font-medium">
          新团队名称
        </label>
        <input
          id="organization-team-name"
          maxLength={128}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={saving || !name.trim()}
        >
          {saving ? '正在创建…' : '创建团队'}
        </Button>
        {failure && (
          <p role="alert" className="text-xs text-destructive">
            {failure}
          </p>
        )}
      </form>
    </section>
  );
}
