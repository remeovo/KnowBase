import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  organizationApi,
  type MemberAccessChanges,
  type OrganizationMember,
  type OrganizationTeam,
} from '@/lib/api';
import { requestFailure } from '@/lib/api-error';

export function MemberAccessEditor({
  member,
  teams,
  onSaved,
}: {
  member: OrganizationMember;
  teams: OrganizationTeam[];
  onSaved: (member: OrganizationMember) => void;
}) {
  const [role, setRole] = useState(member.role);
  const [team, setTeam] = useState(member.team);
  const [evaluation, setEvaluation] = useState(member.evaluationMaintainer);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const changes: MemberAccessChanges = {};
  if (role !== member.role) changes.role = role;
  if (team !== member.team) changes.team = team;
  if (evaluation !== member.evaluationMaintainer)
    changes.evaluationMaintainer = evaluation;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || !Object.keys(changes).length) return;
    setPending(true);
    setFailure('');
    try {
      onSaved(await organizationApi.updateMember(member.id, changes));
    } catch (error) {
      setFailure(requestFailure(error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      aria-label={`编辑 ${member.username} 的权限`}
      onSubmit={(event) => void save(event)}
      className="space-y-3 rounded-lg bg-secondary/50 p-3"
    >
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-medium">
          所属团队
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={team ?? ''}
            onChange={(event) => setTeam(event.target.value || null)}
          >
            <option value="">未分配团队</option>
            {member.team && !teams.some(({ name }) => name === member.team) && (
              <option value={member.team}>{member.team}（原有）</option>
            )}
            {teams.map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-medium">
          业务角色
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={role}
            onChange={(event) =>
              setRole(event.target.value === 'ADMIN' ? 'ADMIN' : 'MEMBER')
            }
          >
            <option value="MEMBER">成员</option>
            <option value="ADMIN">业务管理员</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            className="accent-primary"
            checked={evaluation}
            onChange={(event) => setEvaluation(event.target.checked)}
          />
          评测维护者
        </label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          disabled={pending || !Object.keys(changes).length}
        >
          {pending ? '正在保存…' : '保存成员权限'}
        </Button>
        {changes.team !== undefined && (
          <span className="text-xs text-muted-foreground">
            调组后，按新团队归属判断文档访问权限。
          </span>
        )}
      </div>
      {failure && (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
    </form>
  );
}
