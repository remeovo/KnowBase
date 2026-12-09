// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { documentsApi } from '@/lib/api';
import { documentFixture } from '@/test-fixtures/document';
import { DocumentParseReview } from './document-parse-review';
import { DocumentEvidencePanel } from './document-evidence-panel';
vi.mock('@/lib/api', () => ({
  documentsApi: {
    draft: vi.fn(),
    reviewParse: vi.fn(),
    evidence: vi.fn(),
    resourceAccess: vi.fn(),
  },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const doc = () =>
  ({
    ...documentFixture(),
    ingestion: {
      canManage: true,
      task: { id: 'task', hasDraft: true, state: 'needs_review' },
    },
  }) as any;
describe('parse review and evidence', () => {
  it('requires a review note and issue acknowledgment before adoption', async () => {
    vi.mocked(documentsApi.draft).mockResolvedValue({
      markdown: '候选正文',
      ready: false,
      quality: { issues: [{ code: 'MISSING', message: '缺少图像信息' }] },
    } as any);
    const refresh = vi.fn(async () => {});
    render(<DocumentParseReview document={doc()} onRefresh={refresh} />);
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    await screen.findByText('候选正文');
    const accept = screen.getByRole('button', {
      name: '采用草稿，待提交审核',
    }) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: '核对说明' }), {
      target: { value: '已核对原件' },
    });
    expect(accept.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(accept.disabled).toBe(false);
    fireEvent.click(accept);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(documentsApi.reviewParse).toHaveBeenCalledWith(
      doc().id,
      'task',
      true,
      true,
      '已核对原件',
    );
  });
  it('shows both page fragments and sends only the confirmed table correction', async () => {
    vi.mocked(documentsApi.draft).mockResolvedValue({
      contentId: 'draft',
      markdown: '断行草稿',
      ready: false,
      warnings: [],
      tableCorrections: [
        {
          id: 'split-row-0-90',
          kind: 'split-row',
          pages: [1, 2],
          before: [
            ['A17', 'Hold until'],
            ['', 'lab review'],
          ],
          after: ['A17', 'Hold until lab review'],
        },
        {
          id: 'merged-title-120',
          kind: 'merged-title',
          pages: [4],
          before: [['校准']],
          after: ['校准'],
        },
      ],
    });
    render(
      <DocumentParseReview
        document={doc()}
        onRefresh={vi.fn(async () => {})}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    await screen.findByText('合并后 · A17 | Hold until lab review');
    fireEvent.click(screen.getByRole('checkbox', { name: /将断行合并/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /我已对照/ }));
    fireEvent.change(screen.getByRole('textbox', { name: '核对说明' }), {
      target: { value: '已对照两页原件' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: '采用草稿，待提交审核' }),
    );
    await waitFor(() =>
      expect(documentsApi.reviewParse).toHaveBeenCalledWith(
        doc().id,
        'task',
        true,
        true,
        '已对照两页原件',
        ['split-row-0-90'],
      ),
    );
  });
  it('keeps reviewers informed when draft loading fails and hides controls for readers', async () => {
    vi.mocked(documentsApi.draft).mockRejectedValue(
      new Error('internal secret'),
    );
    const document = doc();
    const { rerender } = render(
      <DocumentParseReview document={document} onRefresh={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('internal secret')).toBeNull();
    rerender(
      <DocumentParseReview
        document={{
          ...document,
          ingestion: { ...document.ingestion, canManage: false },
        }}
        onRefresh={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: '核对解析草稿' }),
    ).toBeNull();
  });
  it('requires fresh review when the candidate task changes', async () => {
    vi.mocked(documentsApi.draft).mockResolvedValue({
      markdown: '旧候选正文',
      ready: false,
      quality: { issues: [{ code: 'REVIEW', message: '需核对' }] },
    } as any);
    const document = doc();
    const { rerender } = render(
      <DocumentParseReview document={document} onRefresh={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    await screen.findByText('旧候选正文');
    fireEvent.change(screen.getByRole('textbox', { name: '核对说明' }), {
      target: { value: '已核对旧候选' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    rerender(
      <DocumentParseReview
        document={{
          ...document,
          ingestion: {
            ...document.ingestion!,
            task: { ...document.ingestion!.task!, id: 'new-task' },
          },
        }}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.queryByText('旧候选正文')).toBeNull();
    expect(
      screen.queryByRole('button', { name: '采用草稿，待提交审核' }),
    ).toBeNull();
    vi.mocked(documentsApi.draft).mockResolvedValue({
      markdown: '新候选正文',
      ready: false,
    } as any);
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    await screen.findByText('新候选正文');
    expect(
      (
        screen.getByRole('textbox', {
          name: '核对说明',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(
      false,
    );
    expect(documentsApi.reviewParse).not.toHaveBeenCalled();
  });
  it('discards a late draft response after the candidate has changed', async () => {
    let complete!: (value: any) => void;
    vi.mocked(documentsApi.draft).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const document = doc();
    const { rerender } = render(
      <DocumentParseReview document={document} onRefresh={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '核对解析草稿' }));
    rerender(
      <DocumentParseReview
        document={{
          ...document,
          ingestion: {
            ...document.ingestion!,
            task: { ...document.ingestion!.task!, id: 'replacement' },
          },
        }}
        onRefresh={vi.fn()}
      />,
    );
    complete({ markdown: '过期的响应', ready: false });
    await waitFor(() =>
      expect(screen.queryByText('过期的响应')).toBeNull(),
    );
    expect(
      screen.getByRole('button', { name: '核对解析草稿' }),
    ).toBeDefined();
  });
  it('loads evidence on demand, pages it, and includes the selected draft', async () => {
    vi.mocked(documentsApi.resourceAccess).mockResolvedValue({
      url: '/source?ticket=bound',
      expiresInSeconds: 300,
    });
    vi.mocked(documentsApi.evidence).mockResolvedValue({
      total: 21,
      items: [
        {
          id: 'row',
          kind: 'worksheet_row',
          source: { sheet: '预算', cellRange: 'A2:B2' },
          text: '研发 0',
          objectKeys: [],
          data: {
            cells: [
              {
                address: 'B2',
                value: 0,
                formula: '1-1',
                hasCachedResult: true,
                cachedResult: 0,
              },
            ],
          },
        },
        {
          id: 'pdf-standard-2',
          kind: 'pdf_parse_candidate',
          source: { page: 2 },
          text: 'Standard 读数待核对',
          objectKeys: [],
          data: { review: 'needs_review' },
        },
      ],
    } as any);
    render(<DocumentEvidencePanel document={doc()} taskId="task" />);
    expect(documentsApi.evidence).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: '查看原件与解析证据' }),
    );
    await screen.findByText('研发 0');
    expect(
      screen.getByText('MinerU Standard 核对候选 · 第 2 页'),
    ).toBeDefined();
    expect(screen.getByText('Standard 读数待核对')).toBeDefined();
    expect(documentsApi.evidence).toHaveBeenCalledWith(doc().id, 0, 'task');
    expect(screen.getByText('B2')).toBeDefined();
    expect(screen.getByText('1-1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(documentsApi.evidence).toHaveBeenCalledWith(
        doc().id,
        20,
        'task',
      ),
    );
  });
});
