import { expect, it } from 'vitest';
import { alignWikiSections, wikiTextDiff } from './wiki-version-diff';
import type { WikiRevision } from './api';

const section = (
  heading: string,
  sectionId?: number,
  chunkIndex = 0,
): WikiRevision['sections'][number] => ({
  sectionId,
  heading,
  text: `${heading}的正文`,
  citations: [
    {
      documentId: 'source',
      reference: {
        version: 1,
        contentId: 'content',
        generation: 'generation',
        chunkIndex,
      },
    },
  ],
});

it('aligns moves, replacements, additions and removals by ID including legacy positional IDs', () => {
  const left = [section('提交'), section('凭证'), section('作废')];
  const right = [
    section('凭证齐全', 2, 1),
    section('提交', 1),
    section('补件', 19),
  ];
  const rows = alignWikiSections(left, right);
  expect(rows.map(({ id }) => id)).toEqual([2, 1, 19, 3]);
  expect(rows[0]).toMatchObject({
    previous: { position: 2 },
    current: { position: 1 },
    moved: true,
    textChanged: true,
    sourcesChanged: true,
  });
  expect(rows[1]).toMatchObject({
    moved: true,
    textChanged: false,
    sourcesChanged: false,
  });
  expect(rows[2].previous).toBeUndefined();
  expect(rows[3].current).toBeUndefined();
});

it('does not mark retained sections moved when an unrelated section is inserted', () => {
  const left = [section('提交', 1), section('凭证', 2)];
  expect(
    alignWikiSections(left, [section('导语', 9), ...left]).every(
      ({ moved }) => !moved,
    ),
  ).toBe(true);
});

it('marks separate Chinese edits while preserving shared text, spaces and emoji', () => {
  const before = '三天内提交，发票用纸质。📄';
  const after = '五天内提交，发票用电子版。📄';
  const { left, right } = wikiTextDiff(before, after);
  expect(left.map(({ text }) => text).join('')).toBe(before);
  expect(right.map(({ text }) => text).join('')).toBe(after);
  expect(left.filter(({ changed }) => changed).map(({ text }) => text)).toEqual(
    ['三', '纸质'],
  );
  expect(
    right.filter(({ changed }) => changed).map(({ text }) => text),
  ).toEqual(['五', '电子版']);
  expect(wikiTextDiff('', '新 👋').right).toEqual([
    { text: '新 👋', changed: true },
  ]);
  expect(wikiTextDiff('旧', '').left).toEqual([{ text: '旧', changed: true }]);
});
