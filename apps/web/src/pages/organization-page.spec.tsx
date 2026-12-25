// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { organizationApi, request, type OrganizationMember } from '@/lib/api';
import { createApiError } from '@/lib/api-error';
import { OrganizationPage } from './organization-page';

vi.mock('@/lib/api', () => ({
  request: vi.fn(),
  organizationApi: {
    teams: vi.fn(),
    members: vi.fn(),
    createTeam: vi.fn(),
    updateMember: vi.fn(),
    createMember: vi.fn(),
  },
}));
const api = vi.mocked(organizationApi);
const member: OrganizationMember = {
  id: 'member',
  username: 'reader',
  displayName: '测试成员',
  role: 'MEMBER',
  team: '研发',
  active: true,
  evaluationMaintainer: false,
  superAdmin: false,
};
const admin: OrganizationMember = {
  ...member,
  id: 'super',
  username: 'owner',
  displayName: '站点负责人',
  role: 'ADMIN',
  superAdmin: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.teams.mockResolvedValue([{ name: '研发' }, { name: '运营' }]);
  api.members.mockResolvedValue([member, admin]);
});
afterEach(cleanup);

it('hides organization data when the API rejects access', async () => {
  api.members.mockRejectedValue(createApiError('FORBIDDEN', { status: 403 }));
  render(<OrganizationPage />);
  await screen.findByRole('alert');
  expect(screen.queryByText('测试成员')).toBeNull();
  expect(screen.queryByRole('button', { name: '创建账号' })).toBeNull();
});

it('creates a team and preserves the form after a rejected write', async () => {
  api.createTeam
    .mockRejectedValueOnce(createApiError('CONFLICT', { status: 409 }))
    .mockResolvedValueOnce({ name: '安全' });
  render(<OrganizationPage />);
  const input = await screen.findByLabelText<HTMLInputElement>('新团队名称');
  fireEvent.change(input, { target: { value: ' 安全 ' } });
  fireEvent.submit(input.closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toContain('已存在');
  expect(input.value).toBe(' 安全 ');
  fireEvent.submit(input.closest('form')!);
  await screen.findByText('已创建团队「安全」。');
  expect(api.createTeam).toHaveBeenLastCalledWith('安全');
  expect(
    screen.getByRole('button', { name: '安全 0' }).getAttribute('aria-pressed'),
  ).toBe('true');
});

it('moves an account and grants evaluation access without changing its business role', async () => {
  api.updateMember.mockResolvedValueOnce({
    ...member,
    team: '运营',
    evaluationMaintainer: true,
  });
  render(<OrganizationPage />);
  await screen.findByText('@owner');
  expect(screen.queryByRole('button', { name: '编辑 owner' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '研发 2' }));
  fireEvent.click(screen.getByRole('button', { name: '编辑 reader' }));
  const editor = screen.getByRole('form', { name: '编辑 reader 的权限' });
  fireEvent.change(within(editor).getByLabelText('所属团队'), {
    target: { value: '运营' },
  });
  fireEvent.click(within(editor).getByLabelText('评测维护者'));
  fireEvent.submit(editor);
  await screen.findByText('已保存 reader 的角色和团队设置。');
  expect(api.updateMember).toHaveBeenCalledWith('member', {
    team: '运营',
    evaluationMaintainer: true,
  });
  expect(
    screen.getByRole('button', { name: '运营 1' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.queryByText('@owner')).toBeNull();
});

it('creates a regular account and opens its access editor', async () => {
  const created = { ...member, id: 'new', username: 'new-reader' };
  api.members
    .mockResolvedValueOnce([member])
    .mockResolvedValueOnce([member, created]);
  api.createMember.mockResolvedValue({ id: created.id });
  render(<OrganizationPage />);
  fireEvent.click(await screen.findByRole('button', { name: '创建账号' }));
  const form = screen.getByRole('form', { name: '创建账号' });
  fireEvent.change(within(form).getByLabelText('用户名'), {
    target: { value: 'new-reader' },
  });
  fireEvent.change(within(form).getByLabelText('显示名称'), {
    target: { value: '新同事' },
  });
  fireEvent.change(within(form).getByLabelText('初始密码'), {
    target: { value: 'ExamplePassword123' },
  });
  fireEvent.change(within(form).getByLabelText('所属团队'), {
    target: { value: '研发' },
  });
  fireEvent.submit(form);
  await screen.findByRole('form', { name: '编辑 new-reader 的权限' });
  expect(api.createMember).toHaveBeenCalledWith({
    username: 'new-reader',
    displayName: '新同事',
    password: 'ExamplePassword123',
    role: 'MEMBER',
    team: '研发',
  });
});

it('configures a GitHub source and displays the completed sync and review link', async () => {
  const githubRequest = vi.mocked(request);
  const source = {
    repository: 'example/handbook',
    directory: 'docs',
    editable: true,
    lastSyncAt: null,
    lastResult: null,
  };
  const result = {
    commit: 'a'.repeat(40),
    imported: 1,
    updated: 2,
    withdrawn: 1,
    unchanged: 3,
    conflicts: ['docs/conflict.md'],
  };
  githubRequest
    .mockResolvedValueOnce({ source: null })
    .mockResolvedValueOnce({ source })
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({
      source: { ...source, editable: false, lastResult: result },
    });
  render(
    <MemoryRouter>
      <OrganizationPage />
    </MemoryRouter>,
  );
  const open = await screen.findByRole('button', {
    name: 'GitHub Markdown 同步',
  });
  expect(githubRequest).not.toHaveBeenCalled();
  fireEvent.click(open);
  fireEvent.change(await screen.findByLabelText('仓库'), {
    target: { value: source.repository },
  });
  fireEvent.change(screen.getByLabelText('目录（可选）'), {
    target: { value: source.directory },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存来源' }));
  fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
  expect(githubRequest).toHaveBeenNthCalledWith(
    2,
    '/organization/github-markdown',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        repository: source.repository,
        directory: source.directory,
      }),
    }),
  );
  expect(githubRequest).toHaveBeenNthCalledWith(
    3,
    '/organization/github-markdown/sync',
    { method: 'POST' },
  );
  await screen.findByText('新增 1 · 更新 2 · 撤回 1 · 未变更 3');
  expect(screen.getByText(/docs\/conflict\.md/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '打开审核队列' }).getAttribute('href'),
  ).toBe('/review');
  expect(screen.queryByRole('button', { name: '编辑来源' })).toBeNull();
});
