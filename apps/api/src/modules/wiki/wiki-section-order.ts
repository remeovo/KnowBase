import { BadRequestException } from '@nestjs/common';
import {
  maxWikiSections,
  type EditWikiSectionDto,
  type WikiStoredSection,
} from './wiki-draft.dto';

export function wikiSectionId(section: WikiStoredSection, index: number) {
  return section.sectionId ?? index + 1;
}

export function newWikiSectionIds(
  sections: readonly WikiStoredSection[],
  latestRevision: number,
) {
  return sections.map((section, index) => ({
    ...section,
    sectionId: latestRevision * maxWikiSections + index + 1,
  }));
}

export function editWikiSections(
  existing: readonly WikiStoredSection[],
  edits: readonly EditWikiSectionDto[],
): WikiStoredSection[] {
  if (existing.length !== edits.length)
    throw new BadRequestException('Editing cannot change the cited sections');

  if (edits.every(({ sectionId }) => sectionId === undefined)) {
    return existing.map((section, index) => ({
      ...section,
      heading: edits[index].heading,
      text: edits[index].text,
    }));
  }

  const available = new Map(
    existing.map((section, index) => [wikiSectionId(section, index), section]),
  );
  return edits.map(({ sectionId, heading, text }) => {
    const prior =
      sectionId === undefined ? undefined : available.get(sectionId);
    if (!prior || sectionId === undefined)
      throw new BadRequestException(
        'Provide each existing Wiki section ID exactly once',
      );
    available.delete(sectionId);
    return { sectionId, heading, text, citations: prior.citations };
  });
}
