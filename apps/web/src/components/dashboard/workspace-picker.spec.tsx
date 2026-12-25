// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { authApi, authStorage, workspaceApi, type Workspace } from '@/lib/api';
import { WorkspacePicker } from './workspace-picker';

vi.mock('@/lib/api', () => ({
  authApi: { me: vi.fn() },
  authStorage: { getToken: () => 'token', set: vi.fn() },
  workspaceApi: { list: vi.fn() },
}));
const organization: Workspace = {
  id: 'a',
  name: '组织 A',
  kind: 'ORGANIZATION',
  role: 'ADMIN',
};
const personal: Workspace = {
  id: 'p',
  name: '我的空间',
  kind: 'PERSONAL',
  role: 'ADMIN',
};

afterEach(cleanup);
it('validates the selected space before changing the session and leaving the old page', async () => {
  const next = {
    id: 'user',
    username: 'reader',
    displayName: 'Reader',
    role: 'ADMIN' as const,
    team: null,
    workspace: personal,
  };
  vi.mocked(workspaceApi.list).mockResolvedValue([organization, personal]);
  vi.mocked(authApi.me).mockResolvedValue(next);
  const onSwitch = vi.fn();
  render(
    <MemoryRouter initialEntries={['/previous']}>
      <Routes>
        <Route
          path="/previous"
          element={
            <WorkspacePicker
              current={organization}
              compact={false}
              onSwitch={onSwitch}
            />
          }
        />
        <Route path="/dashboard" element={<p>工作台已打开</p>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: /切换工作空间/ }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: '我的空间' }));
  expect(await screen.findByText('工作台已打开')).toBeDefined();
  await waitFor(() => expect(onSwitch).toHaveBeenCalledOnce());
  expect(authApi.me).toHaveBeenCalledWith(undefined, personal.id);
  expect(authStorage.set).toHaveBeenCalledWith({
    accessToken: 'token',
    user: next,
  });
});
