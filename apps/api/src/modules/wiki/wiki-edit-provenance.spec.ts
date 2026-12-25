import { BadRequestException } from '@nestjs/common';
import { expect, it } from 'vitest';
import { retainWikiEditSources } from './wiki-edit-provenance';

const source = (chunkIndex: number) => ({
  documentId: 'document',
  reference: {
    version: 1,
    generation: 'generation',
    contentId: 'content',
    chunkIndex,
  },
});
const section = (...indices: number[]) => ({
  heading: 'Heading',
  text: 'Text',
  citations: indices.map(source),
});

it('keeps existing input sources and the citations removed from visible sections exactly once', () => {
  expect(
    retainWikiEditSources(
      [source(0), source(1)],
      [section(2), section(1, 3), section(3)],
      [section(2, 4)],
    ),
  ).toEqual([source(0), source(1), source(3)]);
});

it('rejects a growing history instead of dropping dependencies at the limit', () => {
  const inputs = Array.from({ length: 32 }, (_, index) => source(index));
  expect(retainWikiEditSources(inputs, [section(32)], [section(32)])).toEqual(
    inputs,
  );
  expect(() =>
    retainWikiEditSources(inputs, [section(32)], [section(33)]),
  ).toThrow(BadRequestException);
});
