// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { authStorage, searchApi } from '@/lib/api';
import { travelPolicyApi } from '@/lib/travel-policy-api';
import { TravelPolicyPage } from './travel-policy-page';

vi.mock('@/lib/api', () => ({
  authStorage: { getUser: vi.fn(), subscribe: () => () => {} },
  searchApi: { hybrid: vi.fn() },
  request: vi.fn(),
}));

const reference = {
  version: 2,
  contentId: 'content',
  generation: 'generation',
  chunkIndex: 1,
};
const quote = '上海正式员工住宿上限为 500 元每晚。';
const evidence = {
  title: '差旅正式通知',
  documentId: 'doc',
  reference,
  quote,
  startsOn: '2026-07-01',
  endsBefore: null,
};

function page(role: 'MEMBER' | 'ADMIN') {
  vi.mocked(authStorage.getUser).mockReturnValue({
    id: 'user',
    role,
    workspace: { id: 'org', kind: 'ORGANIZATION' },
  } as ReturnType<typeof authStorage.getUser>);
  render(
    <MemoryRouter>
      <TravelPolicyPage />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('asks for missing query fields and does not offer review to a member', async () => {
  const lookup = vi
    .spyOn(travelPolicyApi, 'lookup')
    .mockResolvedValue({ status: 'clarification', fields: ['city', 'date'] });
  page('MEMBER');
  expect(screen.queryByRole('button', { name: '审核条款' })).toBeNull();
  fireEvent.change(screen.getByLabelText('人员类别'), {
    target: { value: '正式员工' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查询住宿上限' }));
  await screen.findByText('请补充目的地城市、具体出差日期。');
  expect(lookup).toHaveBeenCalledWith({
    city: '',
    date: '',
    traveler: '正式员工',
    approval: undefined,
  });
});

it('presents a conflict with both figures and versioned source links', async () => {
  vi.spyOn(travelPolicyApi, 'lookup').mockResolvedValue({
    status: 'conflict',
    options: [
      { amountFen: 50000, evidence: [evidence] },
      {
        amountFen: 80000,
        evidence: [
          {
            ...evidence,
            title: '补充通知',
            documentId: 'other',
            quote: '住宿上限为 800 元每晚。',
          },
        ],
      },
    ],
  });
  page('MEMBER');
  fireEvent.click(screen.getByRole('button', { name: '查询住宿上限' }));
  await screen.findByRole('heading', { name: '适用条款存在冲突' });
  expect(screen.getByText('500')).toBeTruthy();
  expect(screen.getByText('800')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: evidence.title }).getAttribute('href'),
  ).toContain('/sources/doc?version=2');
  expect(screen.getByRole('link', { name: '补充通知' })).toBeTruthy();
});

it('lets an organization admin approve a source-bound amount without a model', async () => {
  vi.spyOn(travelPolicyApi, 'list').mockResolvedValue({
    items: [],
    next: null,
  });
  const approve = vi
    .spyOn(travelPolicyApi, 'approve')
    .mockResolvedValue({ id: 'policy', revision: 1 });
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    items: [
      {
        documentId: 'doc',
        title: evidence.title,
        sourceReference: reference,
        content: quote,
      },
    ],
  } as Awaited<ReturnType<typeof searchApi.hybrid>>);
  page('ADMIN');
  fireEvent.click(screen.getByRole('button', { name: '审核条款' }));
  fireEvent.change(screen.getByLabelText('原文关键词'), {
    target: { value: '住宿' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查找片段' }));
  fireEvent.click(await screen.findByRole('button', { name: '使用此片段' }));
  for (const [label, value] of [
    ['目的地城市', '上海'],
    ['适用人员类别', '正式员工'],
    ['生效日', '2026-07-01'],
    ['常规上限（元/晚）', '500.25'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const submit = screen.getByRole<HTMLButtonElement>('button', {
    name: '确认审核并启用',
  });
  fireEvent.submit(submit.form!);
  await screen.findByText('条款已审核并启用。');
  expect(approve).toHaveBeenCalledWith(
    expect.objectContaining({
      documentId: 'doc',
      ...reference,
      quote,
      amountFen: 50025,
    }),
    undefined,
  );
});
