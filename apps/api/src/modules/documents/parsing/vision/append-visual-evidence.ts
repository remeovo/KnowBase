import { ParsedDocument } from '../file-parser.types';
import { EvidenceUnit } from '../../evidence/evidence.types';
import { VisualDescription } from './vision-response';

export const VISUAL_EVIDENCE_PROJECTION = 'visual-evidence-projection-v2';

export function appendVisualEvidence(
  result: ParsedDocument,
  image: EvidenceUnit,
  description: VisualDescription,
  revision: string,
  inputSha256: string,
) {
  const observations = [
    description.description,
    ...description.facts,
    ...description.relations.map(
      (edge) => `${edge.from} → ${edge.to}: ${edge.relation}`,
    ),
  ];
  const start = result.markdown.length;
  result.markdown += `\n\n### 图像机器描述（需核对）\n\n${observations.join('\n')}\n\n`;
  (result.sections ??= []).push({
    start,
    end: result.markdown.length,
    source: image.source,
  });
  (result.evidence ??= []).push({
    schema: 'evidence-v1',
    id: `description-${image.id}`,
    kind: 'image',
    source: image.source,
    objectKeys: image.objectKeys,
    text: [
      ...observations,
      ...description.uncertain.map((item) => `待核对: ${item}`),
    ].join('\n'),
    producer: `vision:${revision}`,
    data: {
      representation: 'visual_description',
      markdownStart: start,
      markdownEnd: result.markdown.length,
      inputEvidenceId: image.id,
      review: 'needs_review',
      modelRevision: revision,
      inputSha256,
      ...(description.model ? { model: description.model } : {}),
      description: description.description,
      facts: description.facts,
      relations: description.relations,
      uncertain: description.uncertain,
      ...(description.usage ? { modelUsage: description.usage } : {}),
    },
  });
}
