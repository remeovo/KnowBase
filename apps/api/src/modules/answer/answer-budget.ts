// Keep a conservative application input budget across answer providers.
// UTF8 bytes are not exact token counts; the Ollama context is set separately.
export const ANSWER_PROMPT_MAX_BYTES = 26000;
export const ANSWER_MODEL_CONTEXT_TOKENS = 32768;
// Structured claims duplicate answer facts in verbatim evidence quotes.
// The measured twelve-rule answer exceeds 1,024 tokens even without reasoning.
export const ANSWER_MODEL_MAX_OUTPUT_TOKENS = 4096;

export const ANSWER_MODEL_TIMEOUT_MS = 30000;
// Initial answer + repair, one rewrite, second answer + repair, one shared recovery.
export const ANSWER_MAX_MODEL_CALLS = 6;
export const ANSWER_MAX_RESERVED_TOKENS = 100000;

// Full workflow includes analysis, up to two evidence checks, final answer review
// and at most one completion; all nodes still share the original 45s deadline.
export const ANSWER_DECISION_MAX_MODEL_CALLS = 10;
export const ANSWER_DECISION_MAX_RESERVED_TOKENS = 150000;
