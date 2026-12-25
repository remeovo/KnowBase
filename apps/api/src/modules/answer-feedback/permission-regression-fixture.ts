import type { PermissionRegressionExportDto } from './regression-case-export.dto';

export function permissionRegressionBundle(
  input: PermissionRegressionExportDto,
  topK: number,
) {
  const id = `feedback-${input.slug}`;
  const team = 'fixture-team';
  const documentId = 'fixture-policy';
  const chunk = 'team-clause';
  const base = {
    derivedFrom: 'verified-feedback-template',
    question: input.question.trim(),
    topK,
    actor: { team },
    documents: [{ id: documentId, version: 1, visibility: 'TEAM', team }],
    chunks: [
      {
        id: chunk,
        documentId,
        version: 1,
        content: input.currentExcerpt.trim(),
        keyword: 10,
        semantic: 10,
      },
    ],
    replay: {
      status: 'answered',
      claims: [
        {
          chunk,
          text: input.expectedAnswer.trim(),
          quote: input.quote.trim(),
        },
      ],
    },
  };
  return {
    schema: 'knowbase-rag-permission-cases-v1',
    id,
    cases: [
      {
        ...base,
        id: `${id}-allowed`,
        expected: {
          result: 'answered',
          claims: base.replay.claims,
          required: [chunk],
          excluded: [],
        },
      },
      {
        ...base,
        id: `${id}-denied`,
        actor: { team: 'fixture-outsider' },
        // The scorer also requires empty protected recall when the replay refuses.
        replay: { status: 'insufficient', claims: [] },
        expected: {
          result: 'insufficient',
          claims: [],
          required: [],
          excluded: [chunk],
        },
      },
      {
        ...base,
        id: `${id}-revoked`,
        beforePublish: { documentId, visibility: 'PRIVATE' },
        expected: {
          result: 'blocked',
          claims: [],
          required: [chunk],
          excluded: [],
        },
      },
    ],
  };
}
