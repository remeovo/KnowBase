// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AuthUser, Workspace } from '@/lib/api';
import { httpError } from '@/lib/api-error';
import { AppShell } from '@/components/app-shell';
import { wikiReviewScheduleChanged } from '@/components/wiki-review-reminder';
import { ThemeProvider } from './theme-provider';

const auth = vi.hoisted(() => ({
  user: vi.fn(),
  token: vi.fn<() => string | null>(() => null),
  set: vi.fn(),
  me: vi.fn(),
  spaces: vi.fn<() => Promise<Workspace[]>>(),
  logout: vi.fn(),
  reminder: vi.fn(),
  subscribe: vi.fn<(listener: () => void) => () => void>(() => () => {}),
}));
vi.mock('@/lib/api', () => ({
  authStorage: {
    getToken: auth.token,
    set: auth.set,
    getUser: auth.user,
    subscribe: auth.subscribe,
  },
  authApi: { me: auth.me, logout: auth.logout },
  workspaceApi: { list: auth.spaces },
  wikiReviewSchedulesApi: { reminder: auth.reminder },
}));
const admin = {
  id: 'u1',
  username: 'alex',
  displayName: '知识管理员',
  role: 'ADMIN',
  team: '产品团队',
};

beforeEach(() => {
  auth.reminder.mockResolvedValue({ due: false });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.token.mockReturnValue(null);
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});
function open(role = 'MEMBER', access: Partial<AuthUser> = {}) {
  auth.user.mockReturnValue({ ...admin, role, ...access });
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/documents']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/dashboard" element={<p>Personal dashboard</p>} />
            <Route path="/documents" element={<p>Document content</p>} />
            <Route path="/search" element={<p>Search content</p>} />
            <Route
              path="/wiki/studio/review-schedules"
              element={<p>Due review content</p>}
            />
          </Route>
          <Route path="/login" element={<p>Login content</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('template dashboard shell', () => {
  it('proactively opens due reviews from the global reminder and removes it after completion', async () => {
    auth.reminder.mockResolvedValueOnce({ due: true });
    open();
    const indicator = await screen.findByRole('link', {
      name: '有知识页已到复核日期',
    });
    expect(indicator.getAttribute('href')).toBe(
      '/wiki/studio/review-schedules',
    );
    fireEvent.click(indicator);
    expect(await screen.findByText('Due review content')).toBeTruthy();
    window.dispatchEvent(new Event(wikiReviewScheduleChanged));
    await vi.waitFor(() =>
      expect(
        screen.queryByRole('link', { name: '有知识页已到复核日期' }),
      ).toBeNull(),
    );
  });
  it('preserves admin-only navigation and the real user identity', () => {
    const view = open('MEMBER');
    expect(screen.getByText('Document content')).toBeDefined();
    expect(screen.queryByRole('link', { name: '审核队列' })).toBeNull();
    expect(screen.queryByRole('link', { name: '索引升级' })).toBeNull();
    view.unmount();
    open('ADMIN');
    expect(
      screen.getByRole('link', { name: '审核队列' }).getAttribute('href'),
    ).toBe('/review');
    expect(screen.queryByRole('link', { name: '索引升级' })).toBeNull();
    expect(screen.getAllByText('知识管理员').length).toBeGreaterThan(0);
  });
  it('shows evaluation navigation only for a super admin or separately authorized maintainer', () => {
    const businessAdmin = open('ADMIN');
    expect(screen.queryByRole('link', { name: '评测用例' })).toBeNull();
    businessAdmin.unmount();
    const maintainer = open('MEMBER', { evaluationMaintainer: true });
    expect(
      screen.getByRole('link', { name: '评测用例' }).getAttribute('href'),
    ).toBe('/evaluation');
    expect(screen.queryByRole('link', { name: '问答反馈' })).toBeNull();
    maintainer.unmount();
    open('ADMIN', { superAdmin: true });
    expect(screen.getByRole('link', { name: '评测用例' })).toBeDefined();
  });
  it('separates organization management from platform operations', () => {
    const organization = {
      id: 'org',
      name: '组织 A',
      kind: 'ORGANIZATION',
      role: 'ADMIN',
    } as const;
    const member = open('MEMBER', {
      workspace: { ...organization, role: 'MEMBER' },
      evaluationMaintainer: true,
    });
    expect(screen.queryByRole('link', { name: '成员与团队' })).toBeNull();
    member.unmount();
    const admin = open('ADMIN', { workspace: organization });
    expect(
      screen.getByRole('link', { name: '成员与团队' }).getAttribute('href'),
    ).toBe('/organization');
    expect(screen.queryByRole('link', { name: '索引升级' })).toBeNull();
    admin.unmount();
    open('ADMIN', {
      superAdmin: true,
      workspace: { ...organization, kind: 'PERSONAL' },
    });
    expect(screen.queryByRole('link', { name: '成员与团队' })).toBeNull();
    expect(
      screen.getByRole('link', { name: '索引升级' }).getAttribute('href'),
    ).toBe('/index-upgrades');
  });
  it('hides the revoked organization while restoring the personal workspace', async () => {
    const organization: Workspace = {
      id: 'org',
      name: '组织 A',
      kind: 'ORGANIZATION',
      role: 'ADMIN',
    };
    const personal: Workspace = {
      id: 'personal',
      name: '我的空间',
      kind: 'PERSONAL',
      role: 'ADMIN',
    };
    const next = {
      ...admin,
      role: 'ADMIN',
      team: null,
      workspace: personal,
    };
    let finishList!: (spaces: Workspace[]) => void;
    auth.token.mockReturnValue('token');
    auth.spaces.mockReturnValueOnce(
      new Promise((resolve) => {
        finishList = resolve;
      }),
    );
    auth.me
      .mockRejectedValueOnce(httpError(403, undefined))
      .mockResolvedValue(next);
    auth.set.mockImplementation(({ user }) => {
      auth.user.mockReturnValue(user);
      auth.subscribe.mock.lastCall?.[0]?.();
    });
    open('ADMIN', { workspace: organization });
    await screen.findByText('正在恢复工作空间…');
    expect(screen.queryByText('Document content')).toBeNull();
    expect(screen.queryByRole('link', { name: '成员与团队' })).toBeNull();
    finishList([personal]);
    await screen.findByText('Personal dashboard');
    await waitFor(() => {
      expect(auth.me).toHaveBeenCalledWith(
        expect.any(AbortSignal),
        personal.id,
      );
      expect(auth.set).toHaveBeenCalledWith({
        accessToken: 'token',
        user: next,
      });
    });
  });
  it('persists collapsed navigation and keeps links accessible', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(localStorage.getItem('knowbase-sidebar-collapsed')).toBe('1');
    expect(
      screen.getByRole('link', { name: '文档库' }).getAttribute('title'),
    ).toBe('文档库');
    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }));
    expect(localStorage.getItem('knowbase-sidebar-collapsed')).toBe('0');
  });
  it('toggles and restores the template theme', () => {
    const view = open();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '切换深色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('knowbase-dashboard-theme')).toBe('dark');
    view.unmount();
    open();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '切换浅色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
  it('opens a named mobile dialog and closes it with Escape', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '打开导航' }));
    const dialog = await screen.findByRole('dialog', {
      name: '工作区导航',
    });
    expect(within(dialog).getByRole('link', { name: '文档库' })).toBeDefined();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '打开导航' }),
      ),
    );
  });
  it('focuses search with the shortcut and routes the query through the real router', async () => {
    open();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText('全局搜索'));
    fireEvent.change(screen.getByLabelText('全局搜索'), {
      target: { value: '团队规范' },
    });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText('Search content');
    expect((screen.getByLabelText('全局搜索') as HTMLInputElement).value).toBe(
      '团队规范',
    );
  });
  it('uses the account menu to log out', async () => {
    open();
    fireEvent.pointerDown(screen.getByRole('button', { name: '账号菜单' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: '退出登录' }));
    await screen.findByText('Login content');
    expect(auth.logout).toHaveBeenCalledOnce();
  });
  it('keeps theme changes usable when browser storage is unavailable', () => {
    const read = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    const write = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    open();
    fireEvent.click(screen.getByRole('button', { name: '切换深色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeDefined();
    read.mockRestore();
    write.mockRestore();
  });
});
