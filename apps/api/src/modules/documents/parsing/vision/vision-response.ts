export interface VisualDescription {
  description: string;
  facts: string[];
  relations: Array<{ from: string; to: string; relation: string }>;
  uncertain: string[];
  model?: { requested: string; returned: string };
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}
export function validateVisualDescription(value: VisualDescription): void {
  const text = (value: unknown) =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 8000;
  if (
    !value ||
    !text(value.description) ||
    !Array.isArray(value.facts) ||
    value.facts.length > 64 ||
    !value.facts.every(text) ||
    !Array.isArray(value.uncertain) ||
    value.uncertain.length > 64 ||
    !value.uncertain.every(text) ||
    !Array.isArray(value.relations) ||
    value.relations.length > 64 ||
    !value.relations.every(
      (item) =>
        item && text(item.from) && text(item.to) && text(item.relation),
    )
  )
    throw new Error('Invalid visual description');
}
export function parseVisionResponse(
  payload: any,
  expectedModel: string,
): VisualDescription {
  const { content, ...metadata } = parseVisionEnvelope(
    payload,
    expectedModel,
  );
  validateVisualDescription(content);
  return {
    description: content.description,
    facts: content.facts,
    relations: content.relations,
    uncertain: content.uncertain,
    ...metadata,
  };
}

export function parseVisionEnvelope(payload: any, expectedModel: string) {
  if (
    typeof payload?.model !== 'string' ||
    !/^[a-zA-Z0-9_.:/-]{1,120}$/.test(payload.model) ||
    payload?.choices?.[0]?.finish_reason !== 'stop'
  )
    throw new Error('Unexpected or incomplete vision response');
  const content = JSON.parse(payload.choices[0].message.content);
  const usage = payload.usage;
  if (
    !usage ||
    ![
      usage.prompt_tokens,
      usage.completion_tokens,
      usage.total_tokens,
    ].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens
  )
    throw new Error('Vision usage unavailable');
  // Copy only validated public fields; never persist arbitrary provider fields.
  return {
    content,
    model: { requested: expectedModel, returned: payload.model },
    usage: {
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
      totalTokens: usage.total_tokens,
    },
  };
}
