// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  authStorage,
  documentsApi,
  searchApi,
  wikiApi,
  wikiBooksApi,
  wikiReviewSchedulesApi,
  wikiSourceReviewsApi,
  type HybridSearchItem,
  type ResolvedSource,
  type WikiHistory,
  type WikiPage,
} from '@/lib/api';
import { httpError } from '@/lib/api-error';
import { WikiLegacyLink, WikiReadingPage } from './wiki-page';
import { WikiBookPage } from './wiki-book-page';
import { WikiBookStudioPage } from './wiki-book-studio-page';
import { WikiDueReviewsPage } from './wiki-due-reviews-page';
import { WikiRebuildPage } from './wiki-rebuild-page';
import { WikiReviewSchedulePage } from './wiki-review-schedule-page';
import { WikiSourceReviewPage } from './wiki-source-review-page';
import { WikiStudioDetailPage, WikiStudioPage } from './wiki-studio-page';

vi.mock('@/lib/api', () => ({
  authStorage: { getUser: vi.fn(), subscribe: () => () => {} },
  documentsApi: { resolveSource: vi.fn(), resourceAccess: vi.fn() },
  searchApi: { hybrid: vi.fn() },
  wikiBooksApi: {
    list: vi.fn(),
    listManaged: vi.fn(),
    get: vi.fn(),
    search: vi.fn(),
    containing: vi.fn(),
    manage: vi.fn(),
    save: vi.fn(),
  },
  wikiSourceReviewsApi: { list: vi.fn(), acknowledge: vi.fn() },
  wikiReviewSchedulesApi: {
    get: vi.fn(),
    list: vi.fn(),
    save: vi.fn(),
    complete: vi.fn(),
  },
  wikiApi: {
    list: vi.fn(),
    get: vi.fn(),
    ownership: vi.fn(),
    transferOwnership: vi.fn(),
    createDraft: vi.fn(),
    generate: vi.fn(),
    rebuildContext: vi.fn(),
    rebuild: vi.fn(),
    publish: vi.fn(),
    edit: vi.fn(),
    history: vi.fn(),
    revision: vi.fn(),
    withdraw: vi.fn(),
    restore: vi.fn(),
  },
}));

beforeEach(() => {
  vi.mocked(wikiBooksApi.list).mockResolvedValue({ items: [], next: null });
  vi.mocked(wikiBooksApi.containing).mockResolvedValue({ book: null });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const reference = {
  version: 2,
  contentId: 'content',
  generation: 'generation',
  chunkIndex: 0,
};
const citation = { documentId: 'file', reference };
const sourcePreview: ResolvedSource = {
  title: '账号操作指南',
  version: reference.version,
  location: { kind: 'original' },
  storageKey: 'source/original.txt',
  mimeType: 'text/plain',
  excerpt: '原文规定由直属经理提交开户申请。',
};

const draft: WikiPage = {
  id: 'draft',
  revision: 2,
  title: '退款指南',
  status: 'draft',
  publishedAt: null,
  stateVersion: 3,
  hasDraft: true,
  inputSources: [citation],
  sections: [
    { heading: '审核规则', text: '经审核后发起退款。', citations: [citation] },
  ],
};

function BrowserBack() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>模拟浏览器返回</button>;
}

function open(path: string, role: 'MEMBER' | 'ADMIN', withBack = false) {
  vi.mocked(authStorage.getUser).mockReturnValue({
    id: 'reader',
    username: 'reader',
    displayName: 'Reader',
    team: null,
    role,
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      {withBack && <BrowserBack />}
      <Routes>
        <Route path="/wiki" element={<WikiReadingPage />} />
        <Route path="/wiki/pages/:id" element={<WikiReadingPage />} />
        <Route path="/wiki/books/:id" element={<WikiBookPage />} />
        <Route path="/wiki/studio" element={<WikiStudioPage />} />
        <Route path="/wiki/studio/books" element={<WikiBookStudioPage />} />
        <Route
          path="/wiki/studio/source-reviews"
          element={<WikiSourceReviewPage />}
        />
        <Route path="/wiki/studio/:id" element={<WikiStudioDetailPage />} />
        <Route path="/wiki/studio/:id/rebuild" element={<WikiRebuildPage />} />
        <Route
          path="/wiki/studio/review-schedules"
          element={<WikiDueReviewsPage />}
        />
        <Route
          path="/wiki/studio/:id/review-schedule"
          element={<WikiReviewSchedulePage />}
        />
        <Route path="/wiki/:id" element={<WikiLegacyLink />} />
      </Routes>
    </MemoryRouter>,
  );
}

const dueSchedule = {
  dueOn: '2026-12-24',
  scheduleVersion: 3,
  stateVersion: 8,
  revision: 2,
  today: '2026-12-25',
  reviewedRevision: null,
  reviewedAt: null,
};

it('opens an overdue page and records a confirmed review without publishing', async () => {
  vi.mocked(wikiReviewSchedulesApi.list).mockResolvedValue({
    items: [
      {
        pageId: 'refund',
        dueOn: dueSchedule.dueOn,
        revision: 2,
        title: '报销规则',
      },
    ],
    today: dueSchedule.today,
    next: null,
  });
  vi.mocked(wikiReviewSchedulesApi.get).mockResolvedValue(dueSchedule);
  vi.mocked(wikiReviewSchedulesApi.complete).mockResolvedValue({
    dueOn: null,
    scheduleVersion: 4,
    reviewedRevision: 2,
    reviewedAt: '2026-12-25T02:00:00Z',
  });
  open('/wiki/studio/review-schedules', 'MEMBER');
  expect(await screen.findByText(/已逾期/)).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: '报销规则' }));
  const complete = await screen.findByRole('button', { name: '完成本次复核' });
  expect(complete.hasAttribute('disabled')).toBe(true);
  expect(
    screen
      .getByRole('link', { name: '打开第 2 版发布正文' })
      .getAttribute('href'),
  ).toBe('/wiki/pages/refund');
  fireEvent.click(
    screen.getByRole('checkbox', { name: '已核对当前发布版及其原文' }),
  );
  fireEvent.click(complete);
  expect(wikiReviewSchedulesApi.complete).toHaveBeenCalledWith(
    'refund',
    { stateVersion: 8, scheduleVersion: 3 },
    expect.any(AbortSignal),
  );
  expect(await screen.findByText('已完成本次复核，发布版不变。')).toBeTruthy();
  expect(screen.getByText('上次完成复核：第 2 版')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '完成本次复核' })).toBeNull();
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('saves a calendar date using the independent schedule version and offers cancellation', async () => {
  vi.mocked(wikiReviewSchedulesApi.get).mockResolvedValue({
    ...dueSchedule,
    dueOn: null,
    scheduleVersion: 0,
  });
  vi.mocked(wikiReviewSchedulesApi.save).mockResolvedValueOnce({
    ...dueSchedule,
    dueOn: '2026-12-26',
    scheduleVersion: 1,
  });
  vi.mocked(wikiReviewSchedulesApi.save).mockResolvedValueOnce({
    ...dueSchedule,
    dueOn: null,
    scheduleVersion: 2,
  });
  open('/wiki/studio/refund/review-schedule', 'MEMBER');
  const date = await screen.findByLabelText('下次复核日期');
  expect(date.getAttribute('min')).toBe('2026-12-25');
  fireEvent.change(date, { target: { value: '2026-12-26' } });
  fireEvent.click(screen.getByRole('button', { name: '保存复核日期' }));
  expect(await screen.findByText('已保存复核日期。')).toBeTruthy();
  expect(wikiReviewSchedulesApi.save).toHaveBeenLastCalledWith(
    'refund',
    {
      stateVersion: 8,
      scheduleVersion: 0,
      dueOn: '2026-12-26',
    },
    expect.any(AbortSignal),
  );
  fireEvent.click(screen.getByRole('button', { name: '取消计划' }));
  expect(await screen.findByText('已取消复核计划。')).toBeTruthy();
  expect(wikiReviewSchedulesApi.save).toHaveBeenLastCalledWith(
    'refund',
    {
      stateVersion: 8,
      scheduleVersion: 1,
      dueOn: null,
    },
    expect.any(AbortSignal),
  );
});

it('acknowledges a source review and reloads without opening the stale Wiki content', async () => {
  const task = {
    pageId: 'stable-page',
    revision: 2,
    view: 'published',
    reasons: ['index_changed', 'revision_changed'],
    fingerprint: 'a'.repeat(64),
  } as const;
  const item = { ...task, reasons: [...task.reasons] };
  vi.mocked(wikiSourceReviewsApi.list)
    .mockResolvedValueOnce({ items: [item], next: null })
    .mockResolvedValue({ items: [], next: null });
  vi.mocked(wikiSourceReviewsApi.acknowledge).mockResolvedValue({
    status: 'acknowledged',
  });
  open('/wiki/studio/source-reviews', 'MEMBER');
  expect(
    (
      await screen.findByRole('link', { name: /发布版 · 第 2 版/ })
    ).getAttribute('href'),
  ).toBe('/wiki/studio/stable-page?view=published');
  expect(
    screen.getByRole('link', { name: '用新版原文重建' }).getAttribute('href'),
  ).toBe('/wiki/studio/stable-page/rebuild');
  expect(screen.getByText('原文索引已变化、原文已换版')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '标记已查看' }));
  expect(wikiSourceReviewsApi.acknowledge).toHaveBeenCalledWith(
    item,
    expect.any(AbortSignal),
  );
  expect(
    await screen.findByText('已标记为查看，知识页没有被修改或发布。'),
  ).toBeTruthy();
  expect(await screen.findByText('这一页没有待复核的来源变化。')).toBeTruthy();
  expect(wikiApi.get).not.toHaveBeenCalled();
});

it('rebuilds in the same workspace from freshly selected evidence after confirming draft replacement', async () => {
  const fresh = { ...reference, version: 3 };
  vi.mocked(wikiApi.rebuildContext).mockResolvedValue({
    stateVersion: 8,
    hasDraft: true,
  });
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    query: '新版',
    topK: 8,
    items: [
      {
        documentId: 'new-file',
        sourceReference: fresh,
        title: '新版制度',
        content: '新版原文。',
      } as HybridSearchItem,
    ],
  });
  vi.mocked(wikiApi.rebuild).mockResolvedValue({
    id: 'draft',
    status: 'draft',
  });
  vi.mocked(wikiApi.get)
    .mockRejectedValueOnce(httpError(404, {}))
    .mockResolvedValue({ ...draft, title: '新版退款规则', revision: 5 });
  open('/wiki/studio/draft?view=published', 'MEMBER');
  fireEvent.click(await screen.findByRole('link', { name: '用新版原文重建' }));
  expect(wikiApi.rebuildContext).toHaveBeenCalledWith(
    'draft',
    expect.any(AbortSignal),
  );
  const title = await screen.findByLabelText('主题标题');
  expect((title as HTMLInputElement).value).toBe('');
  fireEvent.change(title, { target: { value: '新版退款规则' } });
  fireEvent.change(screen.getByLabelText('检索原文片段'), {
    target: { value: '新版' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查找资料' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /新版制度/ }));
  const submit = screen.getByRole('button', { name: '重建草稿' });
  expect(submit.hasAttribute('disabled')).toBe(true);
  fireEvent.click(
    screen.getByRole('checkbox', { name: /确认用重建结果替换当前草稿/ }),
  );
  fireEvent.click(submit);
  expect(wikiApi.rebuild).toHaveBeenCalledWith(
    'draft',
    {
      stateVersion: 8,
      title: '新版退款规则',
      sources: [{ documentId: 'new-file', reference: fresh }],
      replaceDraft: true,
    },
    expect.any(AbortSignal),
  );
  expect(
    await screen.findByRole('heading', { name: '新版退款规则' }),
  ).toBeTruthy();
  expect(wikiApi.get).toHaveBeenLastCalledWith(
    'draft',
    'draft',
    expect.any(AbortSignal),
  );
  expect(wikiApi.generate).not.toHaveBeenCalled();
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('does not expose the rebuild form without edit permission', async () => {
  vi.mocked(wikiApi.rebuildContext).mockRejectedValue(httpError(404, {}));
  open('/wiki/studio/missing/rebuild', 'MEMBER');
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByLabelText('检索原文片段')).toBeNull();
  expect(searchApi.hybrid).not.toHaveBeenCalled();
});

it('lets an administrator transfer ownership even when the page content is unavailable', async () => {
  vi.mocked(wikiApi.get).mockRejectedValue(httpError(404, {}));
  vi.mocked(wikiApi.ownership)
    .mockResolvedValueOnce({
      stateVersion: 3,
      username: 'former',
      displayName: '原负责人',
      active: false,
    })
    .mockResolvedValue({
      stateVersion: 4,
      username: 'incoming',
      displayName: '接手人',
      active: true,
    });
  vi.mocked(wikiApi.transferOwnership).mockResolvedValue({
    status: 'transferred',
    stateVersion: 4,
  });
  open('/wiki/studio/draft', 'ADMIN');
  expect(wikiApi.ownership).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: '负责人交接' }));
  expect(await screen.findByText('原负责人')).toBeTruthy();
  const button = screen.getByRole('button', { name: '确认交接' });
  const input = screen.getByLabelText('接手人用户名');
  expect(button.hasAttribute('disabled')).toBe(true);
  fireEvent.change(input, { target: { value: 'former' } });
  expect(button.hasAttribute('disabled')).toBe(true);
  fireEvent.change(input, { target: { value: ' incoming ' } });
  fireEvent.click(button);
  expect(wikiApi.transferOwnership).toHaveBeenCalledWith(
    'draft',
    3,
    'incoming',
  );
  expect(
    await screen.findByText('已交接负责人，发布和草稿版本保持不变。'),
  ).toBeTruthy();
  expect(await screen.findByText('接手人')).toBeTruthy();
});

it('does not show ownership management to a member', async () => {
  vi.mocked(wikiApi.get).mockResolvedValue(draft);
  open('/wiki/studio/draft', 'MEMBER');
  await screen.findByRole('heading', { name: draft.title });
  expect(screen.queryByRole('button', { name: '负责人交接' })).toBeNull();
  expect(wikiApi.ownership).not.toHaveBeenCalled();
});

it('lets a member choose versioned search evidence and opens an unpublished draft', async () => {
  const item = {
    documentId: 'file',
    title: '退款制度',
    content: '经审核后发起退款。',
    sourceReference: reference,
  } as HybridSearchItem;
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [], next: null });
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    query: '退款',
    topK: 8,
    items: [
      item,
      { ...item, title: '没有版本的片段', sourceReference: undefined },
    ],
  });
  vi.mocked(wikiApi.generate).mockResolvedValue({
    id: draft.id,
    status: 'draft',
  });
  vi.mocked(wikiApi.get).mockResolvedValue(draft);
  open('/wiki/studio', 'MEMBER');
  expect(
    screen.getByRole('button', { name: '生成草稿' }).hasAttribute('disabled'),
  ).toBe(true);
  fireEvent.change(screen.getByLabelText('主题标题'), {
    target: { value: draft.title },
  });
  fireEvent.change(screen.getByLabelText('检索原文片段'), {
    target: { value: '退款' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查找资料' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /退款制度/ }));
  expect(screen.queryByText('没有版本的片段')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '生成草稿' }));
  expect(
    await screen.findByRole('heading', { name: draft.title }),
  ).toBeTruthy();
  expect(wikiApi.generate).toHaveBeenCalledWith(
    draft.title,
    [citation],
    expect.any(AbortSignal),
  );
  expect(screen.queryByRole('button', { name: '发布知识页' })).toBeNull();
});

it('builds a two-source onboarding draft by hand and preserves it when a source changes during saving', async () => {
  const handbook = {
    documentId: 'handbook',
    title: '入职手册',
    content: '报到时携带身份证。',
    sourceReference: reference,
  } satisfies Partial<HybridSearchItem>;
  const account = {
    ...handbook,
    documentId: 'account',
    title: '账号操作指南',
    content: '报到后由直属经理发起开户申请。',
  };
  const sections = [
    {
      heading: '报到材料',
      text: handbook.content,
      citations: [{ documentId: handbook.documentId, reference }],
    },
    {
      heading: '开通账号',
      text: account.content,
      citations: [{ documentId: account.documentId, reference }],
    },
  ];
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [], next: null });
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    query: '入职',
    topK: 8,
    items: [handbook, account] as HybridSearchItem[],
  });
  vi.mocked(wikiApi.createDraft)
    .mockRejectedValueOnce(httpError(404, {}))
    .mockResolvedValueOnce({ id: draft.id, status: 'draft' });
  vi.mocked(wikiApi.get).mockResolvedValue({
    ...draft,
    title: '新人入职',
    sections,
    inputSources: [],
  });
  open('/wiki/studio', 'MEMBER');
  fireEvent.click(screen.getByRole('radio', { name: '手工撰写' }));
  fireEvent.change(screen.getByLabelText('主题标题'), {
    target: { value: ' 新人入职 ' },
  });
  fireEvent.change(screen.getByLabelText('检索原文片段'), {
    target: { value: '入职' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查找资料' }));
  fireEvent.click(
    await screen.findByRole('checkbox', { name: /入职手册.*携带身份证/ }),
  );
  fireEvent.click(
    screen.getByRole('checkbox', { name: /账号操作指南.*开户申请/ }),
  );
  fireEvent.click(screen.getByRole('button', { name: '添加小节' }));
  const save = screen.getByRole('button', { name: '保存手工草稿' });
  const sectionGroup = (index: number) =>
    within(screen.getByRole('group', { name: `第 ${index} 节` }));
  for (const [index, section] of sections.entries()) {
    const form = sectionGroup(index + 1);
    fireEvent.change(form.getByLabelText('小节标题'), {
      target: { value: section.heading },
    });
    fireEvent.change(form.getByLabelText('正文'), {
      target: { value: section.text },
    });
  }
  fireEvent.click(sectionGroup(1).getByRole('checkbox', { name: /入职手册/ }));
  expect(save).toHaveProperty('disabled', true);
  fireEvent.click(
    sectionGroup(2).getByRole('checkbox', { name: /账号操作指南/ }),
  );
  vi.mocked(documentsApi.resolveSource).mockResolvedValue(sourcePreview);
  vi.mocked(documentsApi.resourceAccess).mockResolvedValue({
    url: '/source-ticket',
    expiresInSeconds: 60,
  });
  fireEvent.click(screen.getByRole('link', { name: '账号操作指南 · 片段 1' }));
  const preview = await screen.findByRole('dialog', { name: '查看原文' });
  await within(preview).findByText(sourcePreview.excerpt!);
  fireEvent.click(within(preview).getByRole('button', { name: '关闭弹窗' }));
  expect(sectionGroup(2).getByLabelText('正文')).toHaveProperty(
    'value',
    account.content,
  );
  expect(save).toHaveProperty('disabled', false);
  expect(wikiApi.createDraft).not.toHaveBeenCalled();
  fireEvent.click(save);
  await screen.findByText('有引用的原文已失效，请重新检索并选择可用的片段。');
  expect(sectionGroup(2).getByLabelText('正文')).toHaveProperty(
    'value',
    account.content,
  );
  fireEvent.click(
    screen.getByRole('checkbox', { name: /账号操作指南.*开户申请/ }),
  );
  expect(save).toHaveProperty('disabled', true);
  fireEvent.click(
    screen.getByRole('checkbox', { name: /账号操作指南.*开户申请/ }),
  );
  fireEvent.click(save);
  await screen.findByRole('heading', { name: '新人入职' });
  expect(wikiApi.createDraft).toHaveBeenLastCalledWith(
    '新人入职',
    sections,
    expect.any(AbortSignal),
  );
  expect(wikiApi.generate).not.toHaveBeenCalled();
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('shows original citations and requires an explicit review before publishing', async () => {
  vi.mocked(wikiApi.get)
    .mockResolvedValueOnce(draft)
    .mockResolvedValue({ ...draft, status: 'published' });
  vi.mocked(wikiApi.publish).mockResolvedValue({
    id: draft.id,
    status: 'published',
  });
  open('/wiki/draft?view=draft', 'ADMIN');
  const original = await screen.findByRole('link', { name: '查看原文 1' });
  expect(original.getAttribute('href')).toBe(
    '/sources/file?version=2&contentId=content&generation=generation&chunkIndex=0',
  );
  const publish = screen.getByRole('button', { name: '发布知识页' });
  expect(publish.hasAttribute('disabled')).toBe(true);
  fireEvent.click(
    screen.getByRole('checkbox', { name: '已逐节核对结论与原文' }),
  );
  fireEvent.click(publish);
  await waitFor(() =>
    expect(wikiApi.publish).toHaveBeenCalledWith(draft.id, 3),
  );
  expect(await screen.findByText(/已发布知识页 · 第 2 版/)).toBeTruthy();
});

const history: WikiHistory = {
  items: [
    {
      revision: 2,
      title: '退款指南',
      status: 'published',
      publishedAt: '2026-01-01',
      restoredFrom: null,
    },
    {
      revision: 1,
      title: '退款初稿',
      status: 'archived',
      publishedAt: null,
      restoredFrom: null,
    },
  ],
  stateVersion: 4,
  hasDraft: false,
  hasPublication: true,
  next: null,
};

it('lets an author start a new draft from a published version without modifying citations', async () => {
  vi.mocked(wikiApi.get)
    .mockResolvedValueOnce({
      ...draft,
      status: 'published',
      stateVersion: 4,
      hasDraft: false,
    })
    .mockResolvedValue({ ...draft, revision: 3, title: '退款指南修订' });
  vi.mocked(wikiApi.edit).mockResolvedValue({ id: draft.id, status: 'draft' });
  open('/wiki/studio/draft', 'MEMBER');
  fireEvent.click(
    await screen.findByRole('button', { name: '从发布版创建草稿' }),
  );
  fireEvent.change(screen.getByLabelText('知识页标题'), {
    target: { value: '退款指南修订' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存为新草稿' }));
  expect(await screen.findByText('已保存为新草稿。')).toBeTruthy();
  expect(
    await screen.findByRole('heading', { name: '退款指南修订' }),
  ).toBeTruthy();
  expect(wikiApi.edit).toHaveBeenCalledWith(draft.id, 4, '退款指南修订', [
    {
      sectionId: 1,
      heading: draft.sections[0].heading,
      text: draft.sections[0].text,
    },
  ]);
  expect(wikiApi.get).toHaveBeenLastCalledWith(
    draft.id,
    'draft',
    expect.any(AbortSignal),
  );
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('compares two full snapshots and confirms restoration as a separate draft', async () => {
  vi.mocked(wikiApi.get)
    .mockResolvedValueOnce({
      ...draft,
      status: 'published',
      stateVersion: 4,
      hasDraft: false,
    })
    .mockResolvedValue({ ...draft, revision: 3, title: '退款初稿' });
  vi.mocked(wikiApi.history).mockResolvedValue(history);
  vi.mocked(wikiApi.revision)
    .mockResolvedValueOnce({
      ...draft,
      title: '退款初稿',
      revision: 1,
      sections: [{ ...draft.sections[0], text: '旧版本正文。' }],
    })
    .mockResolvedValueOnce({
      ...draft,
      sections: [{ ...draft.sections[0], text: '当前版本正文。' }],
    });
  vi.mocked(wikiApi.restore).mockResolvedValue({
    id: draft.id,
    status: 'draft',
  });
  open('/wiki/studio/draft', 'ADMIN');
  fireEvent.click(await screen.findByRole('button', { name: '版本管理' }));
  fireEvent.click(await screen.findByRole('button', { name: '对比版本' }));
  const changes = await screen.findByRole('article', { name: '小节差异' });
  expect(changes.textContent).toContain('旧版本正文。');
  expect(changes.textContent).toContain('当前版本正文。');
  expect(within(changes).getByText('文字修改')).toBeTruthy();
  expect(changes.querySelector('del')).toBeTruthy();
  expect(changes.querySelector('ins')).toBeTruthy();
  expect(wikiApi.revision).toHaveBeenCalledWith(
    draft.id,
    1,
    expect.any(AbortSignal),
  );
  expect(wikiApi.revision).toHaveBeenCalledWith(
    draft.id,
    2,
    expect.any(AbortSignal),
  );
  fireEvent.click(screen.getByRole('button', { name: '恢复第 1 版为草稿' }));
  expect(wikiApi.restore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认恢复为草稿' }));
  expect(
    await screen.findByText('已将第 1 版恢复为新草稿，需重新审核。'),
  ).toBeTruthy();
  expect(wikiApi.restore).toHaveBeenCalledWith(draft.id, 4, 1);
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('lets an admin confirm withdrawal even when the publication is hidden', async () => {
  vi.mocked(wikiApi.get).mockRejectedValue(httpError(404, {}));
  vi.mocked(wikiApi.history).mockResolvedValue({ ...history, items: [] });
  vi.mocked(wikiApi.withdraw).mockResolvedValue({
    id: draft.id,
    status: 'withdrawn',
  });
  open('/wiki/studio/draft?view=published', 'ADMIN');
  expect(await screen.findByText('无法读取知识页')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '版本管理' }));
  fireEvent.click(await screen.findByRole('button', { name: '撤回发布' }));
  expect(wikiApi.withdraw).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(
    await screen.findByText('已撤回发布，其他读者不再能打开此知识页。'),
  ).toBeTruthy();
  expect(wikiApi.withdraw).toHaveBeenCalledWith(draft.id, 4);
});

const firstBook: WikiPage = {
  ...draft,
  id: 'refund',
  title: '退款操作手册',
  status: 'published',
  publishedAt: '2026-01-01',
  stateVersion: undefined,
  sections: [
    ...draft.sections,
    { heading: '异常处理', text: '核对异常原因。', citations: [citation] },
  ],
};
const secondBook: WikiPage = {
  ...firstBook,
  id: 'travel',
  title: '差旅手册',
  sections: [{ ...firstBook.sections[0], heading: '行程审核' }],
};

it('lands in the first published book, offers chapter links and keeps authoring off the reading page', async () => {
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue(firstBook);
  open('/wiki', 'MEMBER');
  expect(
    await screen.findByRole('heading', { name: firstBook.title }),
  ).toBeTruthy();
  expect(wikiApi.list).toHaveBeenCalledWith(
    'published',
    undefined,
    expect.any(AbortSignal),
    'unfiled',
  );
  expect(wikiApi.get).toHaveBeenCalledWith(
    firstBook.id,
    'published',
    expect.any(AbortSignal),
  );
  const catalog = screen.getByRole('navigation', { name: '手册目录' });
  const catalogToggle = within(catalog).getByRole('button', {
    name: '手册目录',
  });
  expect(catalogToggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(catalogToggle);
  expect(catalogToggle.getAttribute('aria-expanded')).toBe('true');
  expect(
    within(catalog)
      .getByRole('link', { name: firstBook.title })
      .getAttribute('aria-current'),
  ).toBe('page');
  const chapter = within(catalog).getByRole('link', { name: '异常处理' });
  expect(chapter.getAttribute('href')).toEqual(
    '/wiki?book=refund#wiki-chapter-2',
  );
  fireEvent.click(chapter);
  expect(chapter.getAttribute('aria-current')).toBe('location');
  expect(document.activeElement?.id).toBe('wiki-chapter-2');
  expect(wikiApi.get).toHaveBeenCalledTimes(1);
  expect(
    screen.getAllByRole('link', { name: '查看原文 1' })[0].getAttribute('href'),
  ).toContain('chunkIndex=0');
  expect(screen.queryByRole('button', { name: '生成草稿' })).toBeNull();
  expect(screen.queryByRole('link', { name: '编辑与版本管理' })).toBeNull();
  expect(screen.queryByRole('button', { name: '从发布版创建草稿' })).toBeNull();
  expect(screen.queryByRole('button', { name: '版本管理' })).toBeNull();
});

it('previews the exact source in the reading page and rechecks permission each time it opens', async () => {
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue(firstBook);
  vi.mocked(documentsApi.resolveSource)
    .mockResolvedValueOnce(sourcePreview)
    .mockRejectedValueOnce(httpError(403, {}));
  vi.mocked(documentsApi.resourceAccess).mockResolvedValue({
    url: '/source-ticket',
    expiresInSeconds: 60,
  });
  open('/wiki', 'MEMBER');
  const [original] = await screen.findAllByRole('link', { name: '查看原文 1' });
  expect(original.getAttribute('target')).toBeNull();
  expect(documentsApi.resolveSource).not.toHaveBeenCalled();
  fireEvent.click(original);
  const preview = await screen.findByRole('dialog', { name: '查看原文' });
  await within(preview).findByText(sourcePreview.excerpt!);
  expect(documentsApi.resolveSource).toHaveBeenCalledWith(
    'file',
    '?version=2&contentId=content&generation=generation&chunkIndex=0',
    expect.any(AbortSignal),
  );
  fireEvent.click(within(preview).getByRole('button', { name: '关闭弹窗' }));
  await waitFor(() => expect(document.activeElement).toBe(original));
  expect(screen.getByRole('heading', { name: firstBook.title })).toBeTruthy();
  fireEvent.click(original);
  const unavailable = await screen.findByRole('dialog', { name: '查看原文' });
  expect(await within(unavailable).findByText('无法打开引用来源')).toBeTruthy();
  expect(within(unavailable).queryByText(sourcePreview.excerpt!)).toBeNull();
  expect(documentsApi.resolveSource).toHaveBeenCalledTimes(2);
});

it('appends catalog pages without leaving the open book and keeps the directory when switching books', async () => {
  vi.mocked(wikiApi.list)
    .mockResolvedValueOnce({ items: [firstBook], next: 'after-refund' })
    .mockResolvedValueOnce({ items: [secondBook], next: null });
  vi.mocked(wikiApi.get).mockImplementation(async (id) =>
    id === firstBook.id
      ? { ...firstBook, stateVersion: 4, hasDraft: true }
      : secondBook,
  );
  open('/wiki', 'ADMIN');
  expect(
    await screen.findByRole('heading', { name: firstBook.title }),
  ).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '编辑与版本管理' }).getAttribute('href'),
  ).toBe('/wiki/studio/refund?view=draft');
  fireEvent.click(screen.getByRole('button', { name: '更多知识页' }));
  const other = await screen.findByRole('link', { name: secondBook.title });
  expect(screen.getByRole('heading', { name: firstBook.title })).toBeTruthy();
  fireEvent.click(other);
  expect(
    await screen.findByRole('heading', { name: secondBook.title }),
  ).toBeTruthy();
  expect(screen.getByRole('link', { name: firstBook.title })).toBeTruthy();
  expect(wikiApi.list).toHaveBeenCalledTimes(2);
  expect(wikiApi.get).toHaveBeenLastCalledWith(
    secondBook.id,
    'published',
    expect.any(AbortSignal),
  );
});

const assembledBook = {
  id: 'operations',
  title: '行政运营手册',
  description: '团队员工的日常办事说明。',
  pages: [
    { id: firstBook.id, title: firstBook.title },
    { id: secondBook.id, title: secondBook.title },
  ],
};

it('searches only the open book and jumps to the returned section anchor', async () => {
  vi.mocked(wikiBooksApi.get).mockResolvedValue(assembledBook);
  vi.mocked(wikiBooksApi.search).mockResolvedValue({
    items: [
      {
        pageId: firstBook.id,
        title: firstBook.title,
        section: { position: 1, sectionId: 2, heading: '异常处理' },
        excerpt: '发现异常后先核对凭证。',
      },
    ],
  });
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue({
    ...firstBook,
    sections: [
      { ...firstBook.sections[1], sectionId: 2 },
      { ...firstBook.sections[0], sectionId: 1 },
    ],
  });
  open('/wiki/books/operations', 'MEMBER', true);
  const query = await screen.findByRole('textbox', { name: '搜索本手册' });
  fireEvent.change(query, { target: { value: '异常' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  const result = within(
    await screen.findByRole('list', { name: '书内搜索结果' }),
  );
  expect(result.getByText('发现异常后先核对凭证。')).toBeTruthy();
  const link = result.getByRole('link', { name: /异常处理/ });
  expect(link.getAttribute('href')).toBe('/wiki/pages/refund#wiki-chapter-2');
  fireEvent.click(link);
  expect(await screen.findByRole('heading', { name: '异常处理' })).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.id).toBe('wiki-chapter-2'),
  );
  expect(wikiBooksApi.search).toHaveBeenCalledWith(
    assembledBook.id,
    '异常',
    expect.any(AbortSignal),
  );
  vi.mocked(wikiBooksApi.search).mockResolvedValue({
    items: [
      {
        pageId: firstBook.id,
        title: firstBook.title,
        section: null,
        excerpt: '返回后重新核对可见结果。',
      },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: '模拟浏览器返回' }));
  expect(
    (
      await screen.findByRole<HTMLInputElement>('textbox', {
        name: '搜索本手册',
      })
    ).value,
  ).toBe('异常');
  expect(await screen.findByText('返回后重新核对可见结果。')).toBeTruthy();
  expect(wikiBooksApi.search).toHaveBeenCalledTimes(2);
});

it('runs a deep-linked book search and replaces failed results on retry', async () => {
  vi.mocked(wikiBooksApi.get).mockResolvedValue(assembledBook);
  vi.mocked(wikiBooksApi.search)
    .mockRejectedValueOnce(httpError(503, {}))
    .mockResolvedValueOnce({ items: [] });
  open('/wiki/books/operations?q=电子发票', 'MEMBER');
  expect(
    (
      await screen.findByRole<HTMLInputElement>('textbox', {
        name: '搜索本手册',
      })
    ).value,
  ).toBe('电子发票');
  const failure = await screen.findByRole('alert');
  fireEvent.click(within(failure).getByRole('button', { name: '重新尝试' }));
  expect(await screen.findByText(/没有找到可阅读的结果/)).toBeTruthy();
  expect(wikiBooksApi.search).toHaveBeenCalledTimes(2);
});

it('moves a draft section and its original evidence without sending client citations', async () => {
  const other = {
    heading: '异常处理',
    text: '核验异常。',
    citations: [{ ...citation, documentId: 'exception-file' }],
  };
  const source = { ...draft, sections: [...draft.sections, other] };
  vi.mocked(wikiApi.get).mockResolvedValue(source);
  vi.mocked(wikiApi.edit).mockResolvedValue({ id: draft.id, status: 'draft' });
  open('/wiki/studio/draft?view=draft', 'MEMBER');
  fireEvent.click(await screen.findByRole('button', { name: '编辑草稿' }));
  fireEvent.click(screen.getByRole('button', { name: '上移第 2 节' }));
  const moved = within(screen.getByRole('group', { name: '第 1 节' }));
  expect((moved.getByLabelText('第 1 节标题') as HTMLInputElement).value).toBe(
    other.heading,
  );
  expect(
    moved.getByRole('link', { name: '查看原文 1' }).getAttribute('href'),
  ).toContain('/sources/exception-file?');
  fireEvent.click(screen.getByRole('button', { name: '保存为新草稿' }));
  expect(wikiApi.edit).toHaveBeenCalledWith(draft.id, 3, draft.title, [
    { sectionId: 2, heading: other.heading, text: other.text },
    {
      sectionId: 1,
      heading: draft.sections[0].heading,
      text: draft.sections[0].text,
    },
  ]);
  expect(await screen.findByText('已保存为新草稿。')).toBeTruthy();
});

it('removes a section, adds a cited one and replaces an existing source in a single draft save', async () => {
  const extra = { heading: '旧小节', text: '旧内容。', citations: [citation] };
  const updatedCitation = {
    documentId: 'new-file',
    reference: { ...reference, chunkIndex: 2 },
  };
  vi.mocked(wikiApi.get).mockResolvedValue({
    ...draft,
    sections: [...draft.sections, extra],
  });
  vi.mocked(wikiApi.edit).mockResolvedValue({ id: draft.id, status: 'draft' });
  vi.mocked(searchApi.hybrid).mockResolvedValue({
    query: '新规',
    topK: 8,
    items: [
      {
        documentId: updatedCitation.documentId,
        title: '新规',
        content: '新规正文。',
        sourceReference: updatedCitation.reference,
      } as HybridSearchItem,
    ],
  });
  open('/wiki/studio/draft?view=draft', 'MEMBER');
  fireEvent.click(await screen.findByRole('button', { name: '编辑草稿' }));
  fireEvent.click(screen.getByRole('button', { name: '删除第 2 节' }));
  expect(
    screen
      .getByRole('button', { name: '删除第 1 节' })
      .hasAttribute('disabled'),
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '新增小节' }));
  const added = within(screen.getByRole('group', { name: '第 2 节' }));
  fireEvent.change(added.getByLabelText('第 2 节标题'), {
    target: { value: '新小节' },
  });
  fireEvent.change(added.getByLabelText('第 2 节正文'), {
    target: { value: '新规正文。' },
  });
  expect(
    screen
      .getByRole('button', { name: '保存为新草稿' })
      .hasAttribute('disabled'),
  ).toBe(true);
  const existing = within(screen.getByRole('group', { name: '第 1 节' }));
  fireEvent.click(existing.getByRole('button', { name: '移除原文 1' }));
  for (const group of [existing, added]) {
    fireEvent.click(group.getByRole('button', { name: '选择原文片段' }));
    fireEvent.change(group.getByLabelText('检索本节原文'), {
      target: { value: '新规' },
    });
    fireEvent.click(group.getByRole('button', { name: '查找片段' }));
    fireEvent.click(await group.findByRole('button', { name: '引用此片段' }));
    expect(
      group.getByRole('button', { name: '已引用' }).hasAttribute('disabled'),
    ).toBe(true);
  }
  fireEvent.click(screen.getByRole('button', { name: '保存为新草稿' }));
  expect(wikiApi.edit).toHaveBeenCalledWith(draft.id, 3, draft.title, [
    {
      sectionId: 1,
      heading: draft.sections[0].heading,
      text: draft.sections[0].text,
      citations: [updatedCitation],
    },
    { heading: '新小节', text: '新规正文。', citations: [updatedCitation] },
  ]);
  expect(await screen.findByText('已保存为新草稿。')).toBeTruthy();
  expect(wikiApi.generate).not.toHaveBeenCalled();
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('keeps a legacy chapter URL on the same content after the chapter moves', async () => {
  const sections = [
    { ...firstBook.sections[1], sectionId: 2 },
    { ...firstBook.sections[0], sectionId: 1 },
  ];
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue({ ...firstBook, sections });
  open('/wiki?book=refund#wiki-chapter-2', 'MEMBER');
  const chapter = await screen.findByRole('region', { name: '异常处理' });
  expect(chapter.id).toBe('wiki-chapter-2');
  expect(chapter.previousElementSibling).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(chapter));
});

it('opens the same page without redirecting an old chapter anchor to unrelated rebuilt content', async () => {
  const rebuilt = {
    ...firstBook,
    revision: 4,
    sections: [{ ...firstBook.sections[0], sectionId: 25 }],
  };
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [rebuilt], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue(rebuilt);
  open('/wiki/pages/refund#wiki-chapter-1', 'MEMBER');
  expect(
    await screen.findByText(
      '原链接指向的小节不在当前版本中，已打开同一知识页。',
    ),
  ).toBeTruthy();
  expect(document.getElementById('wiki-chapter-1')).toBeNull();
  expect(document.getElementById('wiki-chapter-25')).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe(firstBook.title),
  );
});

it('adds a related page to a draft without publishing it', async () => {
  vi.mocked(wikiApi.get).mockResolvedValue(draft);
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.edit).mockResolvedValue({ id: draft.id, status: 'draft' });
  open('/wiki/studio/draft?view=draft', 'MEMBER');
  fireEvent.click(await screen.findByRole('button', { name: '编辑草稿' }));
  fireEvent.click(screen.getByRole('button', { name: '选择相关页' }));
  expect(
    await screen.findByRole('option', { name: firstBook.title }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText('已发布的知识页'), {
    target: { value: firstBook.id },
  });
  fireEvent.click(screen.getByRole('button', { name: '添加链接' }));
  fireEvent.click(screen.getByRole('button', { name: '保存为新草稿' }));
  expect(wikiApi.edit).toHaveBeenCalledWith(
    draft.id,
    3,
    draft.title,
    [
      {
        sectionId: 1,
        heading: draft.sections[0].heading,
        text: draft.sections[0].text,
      },
    ],
    { addRelatedPageIds: [firstBook.id], removeRelatedPageIds: [] },
  );
  expect(wikiApi.publish).not.toHaveBeenCalled();
  expect(await screen.findByText('已保存为新草稿。')).toBeTruthy();
});

it('shows server-authorized related pages using stable reading links', async () => {
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue({
    ...firstBook,
    relatedPages: [{ id: secondBook.id, title: secondBook.title }],
  });
  open('/wiki/pages/refund', 'MEMBER');
  const related = within(
    await screen.findByRole('navigation', { name: '相关知识页' }),
  );
  expect(
    related.getByRole('link', { name: secondBook.title }).getAttribute('href'),
  ).toBe('/wiki/pages/travel');
});

it('opens the organized handbook and follows only the visible page order', async () => {
  vi.mocked(wikiBooksApi.list).mockResolvedValue({
    items: [assembledBook],
    next: null,
  });
  vi.mocked(wikiBooksApi.get).mockResolvedValue(assembledBook);
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [], next: null });
  vi.mocked(wikiApi.get).mockImplementation(async (id) =>
    id === firstBook.id ? firstBook : secondBook,
  );
  vi.mocked(wikiBooksApi.containing).mockImplementation(async (id) => ({
    book: assembledBook,
    previous: id === firstBook.id ? null : assembledBook.pages[0],
    next: id === firstBook.id ? assembledBook.pages[1] : null,
  }));
  open('/wiki', 'MEMBER');
  fireEvent.click(await screen.findByRole('link', { name: '行政运营手册' }));
  expect(
    await screen.findByRole('heading', { name: assembledBook.title }),
  ).toBeTruthy();
  expect(screen.getByText(assembledBook.description)).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: '开始阅读' }));
  expect(
    await screen.findByRole('heading', { name: firstBook.title }),
  ).toBeTruthy();
  fireEvent.click(
    await screen.findByRole('link', { name: `下一篇 ${secondBook.title}` }),
  );
  expect(
    await screen.findByRole('heading', { name: secondBook.title }),
  ).toBeTruthy();
  expect(
    await screen.findByRole('link', { name: `上一篇 ${firstBook.title}` }),
  ).toBeTruthy();
  const directory = screen.getByRole('navigation', { name: '手册目录' });
  const pages = within(directory).getByRole('list', { name: '手册篇目' });
  expect(within(directory).getByText(secondBook.title)).toBeTruthy();
  expect(
    within(pages).getByRole('link', { name: '行程审核' }).getAttribute('href'),
  ).toBe('/wiki/pages/travel#wiki-chapter-1');
  const search = screen.getByRole('link', { name: '搜索本手册' });
  expect(search.getAttribute('href')).toBe(
    '/wiki/books/operations#wiki-book-search',
  );
  fireEvent.click(search);
  const field = await screen.findByRole('textbox', { name: '搜索本手册' });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(wikiBooksApi.search).not.toHaveBeenCalled();
});

it('lets an admin reorder, remove and add an existing publication in one versioned save', async () => {
  vi.mocked(wikiBooksApi.listManaged).mockResolvedValue({
    items: [assembledBook],
    next: null,
  });
  vi.mocked(wikiBooksApi.manage).mockResolvedValue({
    ...assembledBook,
    structureVersion: 4,
    entries: assembledBook.pages,
  });
  vi.mocked(wikiBooksApi.save).mockResolvedValue({
    id: assembledBook.id,
    structureVersion: 5,
  });
  const extra = { ...firstBook, id: 'prepare', title: '报销材料清单' };
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [extra], next: null });
  open('/wiki/studio/books?edit=operations', 'ADMIN');
  const selected = await screen.findByRole('list', { name: '已选篇目' });
  fireEvent.click(
    within(selected).getByRole('button', { name: `上移 ${secondBook.title}` }),
  );
  expect(within(selected).getAllByRole('listitem')[0].textContent).toContain(
    secondBook.title,
  );
  fireEvent.click(
    within(selected).getByRole('button', { name: `移除 ${firstBook.title}` }),
  );
  fireEvent.change(screen.getByLabelText('选择已发布的独立知识页'), {
    target: { value: extra.id },
  });
  fireEvent.click(screen.getByRole('button', { name: '加入目录' }));
  fireEvent.click(screen.getByRole('button', { name: '保存手册' }));
  expect(await screen.findByText('手册已保存。')).toBeTruthy();
  expect(wikiBooksApi.save).toHaveBeenCalledWith(
    {
      title: assembledBook.title,
      description: assembledBook.description,
      pageIds: [secondBook.id, extra.id],
    },
    { id: assembledBook.id, structureVersion: 4 },
  );
  expect(wikiApi.publish).not.toHaveBeenCalled();
});

it('does not show the handbook editor to a member', () => {
  open('/wiki/studio/books', 'MEMBER');
  expect(screen.getByRole('alert').textContent).toContain('只有管理员');
  expect(wikiBooksApi.listManaged).not.toHaveBeenCalled();
});

it('never shows a draft or a stale catalog title in the reader, even through an old link', async () => {
  vi.mocked(wikiApi.list).mockResolvedValue({ items: [firstBook], next: null });
  vi.mocked(wikiApi.get).mockResolvedValue({ ...draft, title: '未公开草稿' });
  open('/wiki/refund', 'MEMBER');
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(wikiApi.get).toHaveBeenCalledWith(
    firstBook.id,
    'published',
    expect.any(AbortSignal),
  );
  expect(screen.queryByText('未公开草稿')).toBeNull();
  expect(screen.queryByRole('link', { name: '搜索本手册' })).toBeNull();
  expect(screen.queryByRole('link', { name: firstBook.title })).toBeNull();
});
