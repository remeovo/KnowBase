const {
  load,
} = require('../../../../tools/modernization/shadow-runtime.cjs');
function decisionFlow({
  model,
  prompts,
  parent,
  retrieval,
  sourceAccess,
  readiness = { pending: async () => false },
}) {
  const create = (file, name, ...args) =>
    new (load('answer/' + file + '.js')[name])(...args);
  return create(
    'decision/answer-decision-flow.service',
    'AnswerDecisionFlowService',
    create(
      'decision/answer-decision.service',
      'AnswerDecisionService',
      model,
    ),
    readiness,
    retrieval,
    parent,
    create(
      'answer-generation.service',
      'AnswerGenerationService',
      model,
      prompts,
    ),
    prompts,
    create(
      'answer-query-refinement.service',
      'AnswerQueryRefinementService',
      model,
    ),
    create('answer-citation.service', 'AnswerCitationService'),
    sourceAccess,
  );
}
module.exports = { decisionFlow };
