// Initial answer + repair, one rewrite, second answer + repair, one shared recovery.
export const ANSWER_MAX_MODEL_CALLS = 6;
export const ANSWER_MAX_RESERVED_TOKENS = 100000;

// Full workflow includes analysis, up to two evidence checks, final answer review
// and at most one completion; all nodes still share the original 45s deadline.
export const ANSWER_DECISION_MAX_MODEL_CALLS = 10;
export const ANSWER_DECISION_MAX_RESERVED_TOKENS = 150000;
