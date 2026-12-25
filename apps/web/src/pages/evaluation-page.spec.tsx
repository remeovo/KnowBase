// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { evaluationApi } from '@/lib/api';
import { createApiError } from '@/lib/api-error';
import { EvaluationPage } from './evaluation-page';

vi.mock('@/lib/api', () => ({
  evaluationApi: {
    files: vi.fn(),
    read: vi.fn(),
    save: vi.fn(),
  },
}));

const api = vi.mocked(evaluationApi);
const cases = {
  name: 'cases.json',
  editable: true,
  revision: 0,
  content: 'original',
  updatedAt: null,
};
const baseline = {
  name: 'baseline.json',
  editable: false,
  revision: 0,
  content: 'baseline',
  updatedAt: null,
};

function open(superAdmin = false) {
  render(
    <MemoryRouter initialEntries={['/evaluation']}>
      <Routes>
        <Route
          element={
            <Outlet
              context={{
                id: 'u1',
                superAdmin,
                evaluationMaintainer: !superAdmin,
              }}
            />
          }
        >
          <Route path="/evaluation" element={<EvaluationPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  api.files.mockResolvedValue([cases, baseline]);
  api.read.mockImplementation(async (name) =>
    name === cases.name ? cases : baseline,
  );
});
afterEach(cleanup);

it('uses the catalog response to gate direct navigation', async () => {
  api.files.mockRejectedValue(createApiError('FORBIDDEN', { status: 403 }));
  open();
  await screen.findByRole('alert');
  expect(screen.queryByRole('heading', { name: '评测用例' })).toBeNull();
  expect(api.read).not.toHaveBeenCalled();
});

it('shows the baseline read-only and retains edits when a draft write conflicts', async () => {
  api.save.mockRejectedValueOnce(createApiError('CONFLICT', { status: 409 }));
  open();
  const editor =
    await screen.findByLabelText<HTMLTextAreaElement>('cases.json 内容');
  expect(screen.queryByRole('link', { name: '管理评测授权' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查看基线' }));
  expect(
    (await screen.findByLabelText<HTMLTextAreaElement>('baseline.json 内容'))
      .readOnly,
  ).toBe(true);
  fireEvent.change(editor, { target: { value: 'edited' } });
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByRole('alert');
  expect(editor.value).toBe('edited');
  expect(api.save).toHaveBeenCalledWith(cases.name, 0, 'edited');
  api.read.mockResolvedValueOnce({ ...cases, content: 'latest', revision: 1 });
  fireEvent.click(screen.getByRole('button', { name: '载入最新修订' }));
  expect(
    (await screen.findByLabelText<HTMLTextAreaElement>('cases.json 内容'))
      .value,
  ).toBe('latest');
  api.save.mockResolvedValueOnce({ ...cases, content: 'merged', revision: 2 });
  fireEvent.change(screen.getByLabelText('cases.json 内容'), {
    target: { value: 'merged' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText('已保存草稿 · 修订 2');
  expect(api.save).toHaveBeenLastCalledWith(cases.name, 1, 'merged');
});

it('links super administrators to organization management for evaluation grants', async () => {
  open(true);
  expect(
    (await screen.findByRole('link', { name: '管理评测授权' })).getAttribute(
      'href',
    ),
  ).toBe('/organization');
});
