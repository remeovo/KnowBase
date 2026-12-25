// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import {
  answerApi,
  answerFeedbackApi,
  documentsApi,
  searchApi,
  type FeedbackCase,
} from '@/lib/api';
import { httpError } from '@/lib/api-error';
import { AnswerFeedbackPage } from './answer-feedback-page';

vi.mock('@/lib/api', () => ({
  answerApi: { answer: vi.fn() },
  answerFeedbackApi: {
    list: vi.fn(),
    diagnose: vi.fn(),
    verify: vi.fn(),
    exportRegressionCase: vi.fn(),
    exportPermissionRegression: vi.fn(),
  },
  documentsApi: { resolveSource: vi.fn() },
  searchApi: { hybrid: vi.fn() },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const pendingCase: FeedbackCase = {
  id: 'report',
  requestId: 'request',
  question: '住宿上限是多少？',
  topK: 3,
  sourceId: 'S1',
  category: 'citation_wrong',
  note: '新版已变更',
  sources: [],
  createdAt: '2026-12-23T00:00:00Z',
  regressionAddedAt: null,
  revision: 1,
  cause: null,
  repair: null,
  diagnosedAt: null,
  recheckRequestId: null,
  recheckSources: null,
  verificationNote: null,
  verifiedAt: null,
};

it('checks the current source, diagnoses, and rechecks the same question without a manual import', async () => {
  const source = {
    sourceId: 'S1',
    documentId: 'doc',
    sourceReference: {
      version: 1,
      contentId: 'body',
      generation: 'gen',
      chunkIndex: 0,
    },
  };
  const record = { ...pendingCase, sources: [source] };
  const diagnosed = {
    ...record,
    cause: 'materials' as const,
    repair: '发布新版',
    revision: 2,
    diagnosedAt: record.createdAt,
  };
  const updated = {
    ...source,
    sourceReference: { ...source.sourceReference, version: 2 },
  };
  vi.mocked(answerFeedbackApi.list).mockResolvedValue({
    items: [record],
    hasMore: false,
  });
  vi.mocked(documentsApi.resolveSource).mockImplementation(
    async (_id, query) => {
      if (query.includes('version=1')) throw httpError(409, {});
      return {
        title: '新版制度',
        version: 2,
        storageKey: 'file',
        mimeType: 'text/plain',
        location: { kind: 'original' },
        excerpt: '每晚 ¥600',
      };
    },
  );
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    query: record.question,
    topK: 3,
    items: [],
  });
  vi.mocked(answerFeedbackApi.diagnose).mockResolvedValue(diagnosed);
  vi.mocked(answerApi.answer).mockResolvedValue({
    question: record.question,
    status: 'answered',
    answer: '上限为每晚 ¥600',
    citations: [],
    contexts: [],
    feedbackReceipt: 'recheck-ticket',
  });
  const verified = {
    ...diagnosed,
    revision: 3,
    verifiedAt: record.createdAt,
    recheckRequestId: 'new-request',
    verificationNote: '确认 ¥600',
    recheckSources: [updated],
  };
  vi.mocked(answerFeedbackApi.verify).mockResolvedValue(verified);
  render(
    <MemoryRouter>
      <AnswerFeedbackPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /住宿上限/ }));
  expect(await screen.findByText('来源已换版或下线')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '检查当前检索' }));
  expect(await screen.findByText('当前没有命中的片段。')).toBeDefined();
  expect(searchApi.hybrid).toHaveBeenCalledWith(record.question, 3);
  const diagnosis = screen.getByRole('form', { name: '归因与修复' });
  fireEvent.change(within(diagnosis).getByLabelText('问题归因'), {
    target: { value: 'materials' },
  });
  fireEvent.change(within(diagnosis).getByLabelText('归因依据和修复记录'), {
    target: { value: '发布新版' },
  });
  vi.mocked(answerFeedbackApi.list).mockResolvedValue({
    items: [diagnosed],
    hasMore: false,
  });
  fireEvent.submit(diagnosis);
  fireEvent.click(
    await screen.findByRole('button', { name: '按原问题复验' }),
  );
  expect(await screen.findByText('上限为每晚 ¥600')).toBeDefined();
  expect(answerApi.answer).toHaveBeenCalledWith(record.question, 3);
  const verify = screen.getByRole('form', { name: '确认复验' });
  fireEvent.change(within(verify).getByLabelText('复验结论'), {
    target: { value: '确认 ¥600' },
  });
  fireEvent.submit(verify);
  expect(answerFeedbackApi.verify).not.toHaveBeenCalled();
  fireEvent.click(within(verify).getByRole('checkbox'));
  vi.mocked(answerFeedbackApi.list).mockResolvedValue({
    items: [verified],
    hasMore: false,
  });
  fireEvent.submit(verify);
  expect(await screen.findByText('确认 ¥600')).toBeDefined();
  expect(await screen.findByText('每晚 ¥600')).toBeDefined();
  const detail = within(screen.getByRole('article', { name: '反馈详情' }));
  expect(detail.getByRole('heading', { name: '归因与修复' })).toBeDefined();
  expect(detail.getByText('资料缺失或过期')).toBeDefined();
  expect(detail.getByText('发布新版')).toBeDefined();
  expect(detail.queryByRole('form', { name: '归因与修复' })).toBeNull();
  expect(answerFeedbackApi.verify).toHaveBeenCalledWith('report', {
    revision: 2,
    receipt: 'recheck-ticket',
    note: '确认 ¥600',
  });

  vi.mocked(answerFeedbackApi.list).mockResolvedValue({
    items: [verified],
    hasMore: false,
  });
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }));
  expect(await screen.findByText('发布新版')).toBeDefined();
  expect(
    screen
      .getByRole('button', { name: /住宿上限.*已复验/ })
      .getAttribute('aria-pressed'),
  ).toBe('true');
});

it('filters from the first page and ignores a response from a previous filter', async () => {
  const list = vi.mocked(answerFeedbackApi.list);
  let resolvePending!: (value: {
    items: FeedbackCase[];
    hasMore: boolean;
  }) => void;
  list.mockResolvedValueOnce({ items: [pendingCase], hasMore: true });
  list.mockResolvedValueOnce({
    items: [{ ...pendingCase, question: '第二页记录' }],
    hasMore: false,
  });
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePending = resolve;
      }),
  );
  list.mockResolvedValueOnce({ items: [], hasMore: false });
  render(
    <MemoryRouter>
      <AnswerFeedbackPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
  expect(await screen.findByText('第二页记录')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '待归因' }));
  fireEvent.click(screen.getByRole('button', { name: '已复验' }));
  expect(await screen.findByText('暂无已复验的反馈。')).toBeDefined();
  expect(list).toHaveBeenNthCalledWith(
    2,
    { offset: 30, status: undefined },
    expect.any(AbortSignal),
  );
  expect(list).toHaveBeenNthCalledWith(
    3,
    { offset: 0, status: 'needs_diagnosis' },
    expect.any(AbortSignal),
  );
  expect(list).toHaveBeenNthCalledWith(
    4,
    { offset: 0, status: 'verified' },
    expect.any(AbortSignal),
  );
  expect(list.mock.calls[2][1].aborted).toBe(true);
  await act(async () =>
    resolvePending({ items: [pendingCase], hasMore: false }),
  );
  expect(screen.queryByText(pendingCase.question)).toBeNull();
  expect(screen.queryByRole('button', { name: '上一页' })).toBeNull();
});

it('refills the pending queue after a diagnosis and shows the case under the new status', async () => {
  const diagnosed: FeedbackCase = {
    ...pendingCase,
    revision: 2,
    diagnosedAt: pendingCase.createdAt,
    cause: 'materials',
    repair: '发布新版',
  };
  const list = vi.mocked(answerFeedbackApi.list);
  list.mockResolvedValueOnce({ items: [pendingCase], hasMore: false });
  list.mockResolvedValueOnce({ items: [pendingCase], hasMore: false });
  list.mockResolvedValueOnce({
    items: [{ ...pendingCase, id: 'next', question: '下一条待归因反馈' }],
    hasMore: false,
  });
  list.mockResolvedValueOnce({ items: [diagnosed], hasMore: false });
  vi.mocked(answerFeedbackApi.diagnose).mockResolvedValue(diagnosed);
  render(
    <MemoryRouter>
      <AnswerFeedbackPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '待归因' }));
  fireEvent.click(await screen.findByRole('button', { name: /住宿上限/ }));
  const form = screen.getByRole('form', { name: '归因与修复' });
  fireEvent.change(within(form).getByLabelText('归因依据和修复记录'), {
    target: { value: '发布新版' },
  });
  fireEvent.submit(form);
  expect(await screen.findByText('下一条待归因反馈')).toBeDefined();
  expect(screen.getByRole('status').textContent).toBe(
    '已保存，工单状态为「待复验」。',
  );
  expect(screen.queryByRole('article', { name: '反馈详情' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '待复验' }));
  expect(
    await screen.findByRole('button', { name: /住宿上限.*待复验/ }),
  ).toBeDefined();
});

it('keeps the selected filter when retrying and returns to the first page if the last page emptied', async () => {
  const list = vi.mocked(answerFeedbackApi.list);
  list.mockResolvedValueOnce({ items: [], hasMore: false });
  list.mockRejectedValueOnce(httpError(503, {}));
  list.mockResolvedValueOnce({ items: [pendingCase], hasMore: true });
  list.mockResolvedValueOnce({ items: [], hasMore: false });
  list.mockResolvedValueOnce({ items: [pendingCase], hasMore: false });
  render(
    <MemoryRouter>
      <AnswerFeedbackPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: '待归因' }));
  expect(await screen.findByText('无法加载反馈')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '重新尝试' }));
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
  expect(await screen.findByText(pendingCase.question)).toBeDefined();
  expect(list.mock.calls.slice(1).map(([query]) => query)).toEqual([
    { offset: 0, status: 'needs_diagnosis' },
    { offset: 0, status: 'needs_diagnosis' },
    { offset: 30, status: 'needs_diagnosis' },
    { offset: 0, status: 'needs_diagnosis' },
  ]);
  expect(screen.queryByRole('button', { name: '上一页' })).toBeNull();
});

it('loads automatically collected cases in the regression queue', async () => {
  const list = vi.mocked(answerFeedbackApi.list);
  list.mockResolvedValueOnce({ items: [], hasMore: false });
  list.mockResolvedValueOnce({
    items: [
      {
        ...pendingCase,
        note: '',
        regressionAddedAt: pendingCase.createdAt,
      },
    ],
    hasMore: false,
  });
  render(
    <MemoryRouter>
      <AnswerFeedbackPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: '回归用例' }));
  const collected = await screen.findByRole('button', {
    name: /住宿上限.*已收录/,
  });
  expect(collected.textContent).toContain('待归因');
  expect(list).toHaveBeenLastCalledWith(
    { offset: 0, status: 'regression' },
    expect.any(AbortSignal),
  );
});

it('downloads a synthetic regression case only from a verified collected ticket', async () => {
  const record = {
    ...pendingCase,
    revision: 3,
    regressionAddedAt: pendingCase.createdAt,
    verifiedAt: pendingCase.createdAt,
  };
  vi.mocked(answerFeedbackApi.list).mockResolvedValue({
    items: [record],
    hasMore: false,
  });
  vi.mocked(answerFeedbackApi.exportRegressionCase).mockResolvedValue({
    id: 'feedback-stay-limit',
  });
  const createUrl = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:fixture');
  const revokeUrl = vi
    .spyOn(URL, 'revokeObjectURL')
    .mockImplementation(() => {});
  let filename = '';
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
  try {
    render(
      <MemoryRouter>
        <AnswerFeedbackPage />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /住宿上限.*已复验/ }),
    );
    fireEvent.click(screen.getByText('生成换版回归用例'));
    const form = screen.getByRole('form', { name: '生成换版回归用例' });
    expect(within(form).getByLabelText('脱敏后的问题')).toHaveProperty(
      'value',
      '',
    );
    for (const [label, value] of Object.entries({
      用例标识: 'stay-limit',
      脱敏后的问题: '试验宿舍每晚限额是多少？',
      旧版文档片段: '旧版每晚 90 元。',
      新版文档片段: '新版每晚 120 元。',
      预期引用原句: '新版每晚 120 元。',
      预期结论: '每晚 120 元。',
      模拟文档权限: 'TEAM',
    }))
      fireEvent.change(within(form).getByLabelText(label), {
        target: { value },
      });
    fireEvent.submit(form);
    expect(await screen.findByText('已生成用例 JSON')).toBeDefined();
    expect(answerFeedbackApi.exportRegressionCase).toHaveBeenCalledWith(
      record.id,
      {
        revision: 3,
        slug: 'stay-limit',
        question: '试验宿舍每晚限额是多少？',
        previousExcerpt: '旧版每晚 90 元。',
        currentExcerpt: '新版每晚 120 元。',
        quote: '新版每晚 120 元。',
        expectedAnswer: '每晚 120 元。',
        visibility: 'TEAM',
      },
    );
    expect(filename).toBe('feedback-stay-limit.json');
    expect(revokeUrl).toHaveBeenCalledWith('blob:fixture');

    vi.mocked(
      answerFeedbackApi.exportPermissionRegression,
    ).mockResolvedValue({ cases: [] });
    fireEvent.click(screen.getByText('生成权限回归用例'));
    const permissions = screen.getByRole('form', {
      name: '生成权限回归用例',
    });
    expect(within(permissions).queryByLabelText('旧版文档片段')).toBeNull();
    const evidence = {
      用例标识: 'team-limit',
      脱敏后的问题: '例行演练要多久？',
      团队文档片段: '演练为 30 分钟。',
      预期引用原句: '演练为 30 分钟。',
      预期结论: '30 分钟。',
    };
    for (const [label, value] of Object.entries(evidence))
      fireEvent.change(within(permissions).getByLabelText(label), {
        target: { value },
      });
    fireEvent.submit(permissions);
    await within(permissions).findByText('已生成用例 JSON');
    expect(
      answerFeedbackApi.exportPermissionRegression,
    ).toHaveBeenCalledExactlyOnceWith(record.id, {
      revision: 3,
      slug: evidence.用例标识,
      question: evidence.脱敏后的问题,
      currentExcerpt: evidence.团队文档片段,
      quote: evidence.预期引用原句,
      expectedAnswer: evidence.预期结论,
    });
    expect(filename).toBe('feedback-team-limit-permissions.json');
  } finally {
    click.mockRestore();
    revokeUrl.mockRestore();
    createUrl.mockRestore();
  }
});
