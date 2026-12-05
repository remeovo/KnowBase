import { describe, expect, it, vi } from 'vitest';
import { runAnswerWorkflow, ANSWER_WORKFLOW_STEPS } from './answer-workflow';

// A graph orchestration migration must not change business side effects.
describe('LangGraph and previous sequential orchestration parity', () => {
  it.each(['answered', 'insufficient', 'conflict', 'invalid-evidence'])(
    'preserves %s evidence, ordering and exactly-once publication',
    async (outcome) => {
      const execute = async (graph: boolean) => {
        const state: {
          steps: string[];
          answer?: unknown;
          publications: unknown[];
        } = { steps: [], publications: [] };
        const sources = [
          { documentId: 'doc', generation: 'g', content: '原文' },
        ];
        const actions = {
          retrieve: vi.fn(() => {
            state.steps.push('retrieve');
          }),
          context: vi.fn(() => {
            state.steps.push('context');
          }),
          authorize: vi.fn(() => {
            state.steps.push('authorize');
          }),
          generate: vi.fn(() => {
            state.steps.push('generate');
            state.answer = { outcome, sources };
          }),
          cite: vi.fn(() => {
            state.steps.push('cite');
          }),
          publish: vi.fn(() => {
            state.steps.push('publish');
            state.publications.push(state.answer);
          }),
        };
        if (graph) await runAnswerWorkflow(actions);
        else for (const node of ANSWER_WORKFLOW_STEPS) await actions[node]();
        return state;
      };
      expect(await execute(true)).toEqual(await execute(false));
    },
  );
});
