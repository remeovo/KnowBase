import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EvaluationDraftStore } from './evaluation-draft.store';
import type { SaveEvaluationDraftDto } from './evaluation.dto';

const catalogPath = 'benchmarks/knowbase-rag-regression-v1';
const files = [
  { name: 'cases.json', editable: true },
  { name: 'baseline.json', editable: false },
] as const;

function validateDraft(content: string) {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new BadRequestException('Invalid evaluation draft JSON');
  }
  if (!data || typeof data !== 'object' || !('cases' in data))
    throw new BadRequestException('Invalid evaluation cases format');
  const { schema, provenance, cases } = data as Record<string, unknown>;
  if (
    schema !== 'knowbase-rag-regression-cases-v1' ||
    provenance !== 'synthetic-feedback-derivatives-and-controls' ||
    !Array.isArray(cases) ||
    !cases.length ||
    !cases.every(
      (item) =>
        item &&
        typeof item.id === 'string' &&
        /^[a-z][a-z0-9-]+$/.test(item.id),
    ) ||
    new Set(cases.map(({ id }) => id)).size !== cases.length
  ) {
    throw new BadRequestException('Invalid evaluation cases format');
  }
}

@Injectable()
export class EvaluationCatalogService {
  constructor(private readonly drafts: EvaluationDraftStore) {}

  list() {
    return files;
  }

  async read(workspace: string, name: string) {
    const file = files.find((entry) => entry.name === name);
    if (!file) throw new NotFoundException('Unknown evaluation file');
    const draft = file.editable
      ? await this.drafts.find(workspace, file.name)
      : undefined;
    if (draft) return { ...file, ...draft };
    const content = await readFile(
      join(__dirname, '../../../../../', catalogPath, file.name),
      'utf8',
    )
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        // Nest emits dist/src when the build also includes repository-level test helpers.
        return readFile(
          join(__dirname, '../../../../../../', catalogPath, file.name),
          'utf8',
        );
      })
      .catch((cause: unknown) => {
        throw new ServiceUnavailableException('Evaluation file unavailable', {
          cause,
        });
      });
    return { ...file, content, revision: 0, updatedAt: null };
  }

  async save(
    workspace: string,
    name: string,
    { content, revision }: SaveEvaluationDraftDto,
  ) {
    const file = files.find((entry) => entry.name === name && entry.editable);
    if (!file) throw new NotFoundException('Unknown editable evaluation file');
    validateDraft(content);
    const draft = await this.drafts.save(
      workspace,
      file.name,
      content,
      revision,
    );
    if (!draft) throw new ConflictException('Evaluation draft has changed');
    return { ...file, ...draft };
  }
}
