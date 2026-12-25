import { GitHubMarkdownSource } from '@/components/organization/github-markdown-source';
import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import { TeamDirectory } from '@/components/organization/team-directory';
import { MemberAccessEditor } from '@/components/organization/member-access-editor';
import { AddExistingMember } from '@/components/organization/add-existing-member';
import { CreateMemberForm } from '@/components/organization/create-member-form';
import { Button } from '@/components/ui/button';
import {
  organizationApi,
  type AuthUser,
  type OrganizationMember,
  type OrganizationTeam,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

export function OrganizationPage() {
  const user = useOutletContext<AuthUser | null>();
  return (
    <OrganizationWorkspace
      key={`${user?.id}:${user?.workspace?.id}:${user?.role}`}
      currentId={user?.id}
    />
  );
}

function OrganizationWorkspace({ currentId }: { currentId?: string }) {
  const [data, setData] = useState<{
    teams: OrganizationTeam[];
    members: OrganizationMember[];
  }>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [attempt, setAttempt] = useState(0);
  const [selectedTeam, setSelectedTeam] = useState<string | null>();
  const [selectedMember, setSelectedMember] = useState<string>();
  const [search, setSearch] = useState('');
  const [sourceOpen, setSourceOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [removeFailure, setRemoveFailure] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      organizationApi.teams(signal),
      organizationApi.members(signal),
    ]).then(
      ([teams, members]) => {
        if (!signal.aborted) setData({ teams, members });
      },
      (error) => {
        if (!signal.aborted) setFailure(requestFailure(error));
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const reload = () => {
    setData(undefined);
    setFailure(undefined);
    setAttempt((value) => value + 1);
  };
  if (failure)
    return (
      <RequestFailure
        title="无法打开成员与团队"
        failure={failure}
        onRetry={reload}
      />
    );
  if (!data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在加载成员与团队…
      </p>
    );

  const query = search.trim().toLowerCase();
  const visible = data.members.filter(
    (member) =>
      (selectedTeam === undefined || selectedTeam === member.team) &&
      (member.username.toLowerCase().includes(query) ||
        member.displayName.toLowerCase().includes(query)),
  );

  const updateMember = (updated: OrganizationMember) => {
    setData(
      (current) =>
        current && {
          ...current,
          members: current.members.map((member) =>
            member.id === updated.id ? updated : member,
          ),
        },
    );
    if (selectedTeam !== undefined && selectedTeam !== updated.team)
      setSelectedTeam(updated.team);
    setNotice(`已保存 ${updated.username} 的角色和团队设置。`);
  };

  const removeMember = async (member: OrganizationMember) => {
    setRemoving(member.id);
    setRemoveFailure('');
    try {
      await organizationApi.removeMember(member.id);
      setData(
        (current) =>
          current && {
            ...current,
            members: current.members.filter(({ id }) => id !== member.id),
          },
      );
      setSelectedMember(undefined);
      setNotice(`已将 ${member.username} 移出当前组织。`);
    } catch (error) {
      setRemoveFailure(requestFailure(error).message);
    } finally {
      setRemoving(undefined);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="组织管理"
        title="成员与团队"
        description="管理账号、团队归属和专项授权。"
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAdding(true);
                setCreating(false);
              }}
              disabled={adding}
            >
              添加已有账号
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setCreating(true);
                setAdding(false);
              }}
              disabled={creating}
            >
              创建账号
            </Button>
          </>
        }
      />
      <section className="rounded-xl border border-border bg-background">
        <Button
          className="w-full justify-start px-4 sm:px-5"
          variant="ghost"
          aria-expanded={sourceOpen}
          onClick={() => setSourceOpen(!sourceOpen)}
        >
          GitHub Markdown 同步
        </Button>
        {sourceOpen && <GitHubMarkdownSource />}
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-[230px_minmax(0,1fr)]">
        <TeamDirectory
          teams={data.teams}
          members={data.members}
          selected={selectedTeam}
          onSelect={(team) => {
            setSelectedTeam(team);
            setSelectedMember(undefined);
            setNotice('');
          }}
          onCreated={(team) => {
            setData(
              (current) =>
                current && {
                  ...current,
                  teams: [...current.teams, team].sort((a, b) =>
                    a.name.localeCompare(b.name),
                  ),
                },
            );
            setSelectedTeam(team.name);
            setSelectedMember(undefined);
            setSearch('');
            setNotice(`已创建团队「${team.name}」。`);
          }}
        />
        <section
          className="min-w-0 space-y-4 rounded-xl border p-4 sm:p-5"
          aria-label="成员列表"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">
              成员{' '}
              <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">
                {visible.length}
              </span>
            </h2>
            <input
              type="search"
              aria-label="搜索成员"
              placeholder="按用户名或显示名称搜索"
              className="h-9 w-full max-w-xs rounded-md border bg-background px-3 text-sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {notice && (
            <p role="status" className="text-sm text-muted-foreground">
              {notice}
            </p>
          )}
          {adding && (
            <AddExistingMember
              onCancel={() => setAdding(false)}
              onAdded={(member) => {
                setData(
                  (current) =>
                    current && {
                      ...current,
                      members: [...current.members, member].sort((a, b) =>
                        a.username.localeCompare(b.username),
                      ),
                    },
                );
                setAdding(false);
                setSearch('');
                setSelectedTeam(undefined);
                setSelectedMember(member.id);
                setNotice(`已添加 ${member.username}。`);
              }}
            />
          )}
          {creating && (
            <CreateMemberForm
              teams={data.teams}
              onCancel={() => setCreating(false)}
              onCreated={(id) => {
                setCreating(false);
                setSelectedTeam(undefined);
                setSelectedMember(id);
                setSearch('');
                setNotice('账号已创建，可以进一步编辑角色和专项权限。');
                reload();
              }}
            />
          )}
          {visible.length === 0 && (
            <p className="text-sm text-muted-foreground">
              没有符合条件的成员。
            </p>
          )}
          <ul className="divide-y">
            {visible.map((member) => {
              const editable =
                member.active && (Boolean(currentId) || !member.superAdmin);
              const expanded = editable && selectedMember === member.id;
              return (
                <li key={member.id} className="space-y-3 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all text-sm font-medium">
                        {member.displayName}{' '}
                        <span className="text-xs font-normal text-muted-foreground">
                          @{member.username}
                        </span>
                      </p>
                      <p className="mt-1 break-words text-xs text-muted-foreground">
                        {member.team || '未分配团队'} ·{' '}
                        {member.role === 'ADMIN' ? '业务管理员' : '成员'}
                        {member.superAdmin && ' · 平台超级管理员'}
                        {member.evaluationMaintainer && ' · 评测维护者'}
                        {!member.active && ' · 已停用'}
                      </p>
                    </div>
                    {editable && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-expanded={expanded}
                        aria-label={`编辑 ${member.username}`}
                        onClick={() => {
                          setSelectedMember(expanded ? undefined : member.id);
                          setNotice('');
                          setRemoveFailure('');
                        }}
                      >
                        {expanded ? '收起' : '编辑权限'}
                      </Button>
                    )}
                  </div>
                  {expanded && (
                    <>
                      <MemberAccessEditor
                        key={JSON.stringify([
                          member.id,
                          member.team,
                          member.role,
                          member.evaluationMaintainer,
                        ])}
                        member={member}
                        teams={data.teams}
                        onSaved={updateMember}
                      />
                      {member.id !== currentId && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructiveOutline"
                          disabled={removing !== undefined}
                          onClick={() => {
                            if (
                              window.confirm(
                                `将 ${member.username} 移出当前组织？`,
                              )
                            )
                              void removeMember(member);
                          }}
                        >
                          移出组织
                        </Button>
                      )}
                      {removeFailure && (
                        <p role="alert" className="text-xs text-destructive">
                          {removeFailure}
                        </p>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
