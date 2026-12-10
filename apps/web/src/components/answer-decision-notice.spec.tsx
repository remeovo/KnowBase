// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AnswerDecisionNotice } from './answer-decision-notice';
import type { AnswerResult } from '@/lib/api';
afterEach(cleanup);
const result = (status: AnswerResult['status']): AnswerResult => ({
  question: '问题',
  status,
  answer: '内容',
  citations: [],
  contexts: [],
});
describe('workflow result presentation', () => {
  it('shows partial gaps separately from source-supported answer', () => {
    render(
      <MemoryRouter>
        <AnswerDecisionNotice
          result={{
            ...result('partial'),
            decision: {
              requirements: ['材料', '额度'],
              missing: ['额度'],
              stopReason: 'incomplete_answer',
              retrievalRounds: 2,
            },
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('部分回答')).toBeDefined();
    expect(screen.getByText('暂缺：额度')).toBeDefined();
  });
  it('clarifies by letting the user edit the original question rather than inventing an answer', () => {
    const click = vi.fn();
    render(
      <MemoryRouter>
        <AnswerDecisionNotice
          result={result('clarification')}
          onClarify={click}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '补充原问题' }));
    expect(click).toHaveBeenCalledOnce();
  });
  it('shows conflicting quotes and document source links', () => {
    render(
      <MemoryRouter>
        <AnswerDecisionNotice
          result={{
            ...result('conflict'),
            conflicts: [
              {
                sourceId: 'S1',
                title: '记录甲',
                documentId: 'doc',
                requirement: '期限',
                quote: '期限6天。',
              },
            ],
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('来源冲突')).toBeDefined();
    expect(screen.getByText('期限6天。')).toBeDefined();
    expect(screen.getByRole('link').getAttribute('href')).toContain(
      '/documents/doc',
    );
  });
  it('shows conflicts by requirement alongside a partial answer and unrelated missing evidence', () => {
    render(
      <MemoryRouter>
        <AnswerDecisionNotice
          result={{
            ...result('partial'),
            decision: {
              requirements: ['材料', '额度', '周期'],
              missing: ['周期'],
              stopReason: 'incomplete_answer',
              retrievalRounds: 1,
            },
            conflicts: [
              {
                sourceId: 'S2',
                title: '甲版规定',
                documentId: 'a',
                requirement: '额度',
                quote: '额度五千元。',
              },
              {
                sourceId: 'S3',
                title: '乙版规定',
                documentId: 'b',
                requirement: '额度',
                quote: '额度三千元。',
              },
            ],
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('部分回答')).toBeDefined();
    expect(screen.getByText('暂缺：周期')).toBeDefined();
    expect(screen.getByText('来源冲突：额度')).toBeDefined();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
});
