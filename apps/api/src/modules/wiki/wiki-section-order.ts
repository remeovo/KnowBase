import { BadRequestException } from '@nestjs/common';
import {
  maxWikiSections,
  type EditWikiSectionDto,
  type WikiStoredSection,
} from './wiki-draft.dto';
import { wikiCitationKey } from './wiki-citation-key';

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
  latestRevision: number,
): WikiStoredSection[] {
  if (edits.every(({ sectionId, citations }) => !sectionId && !citations)) {
    if (existing.length !== edits.length)
      throw new BadRequestException('Provide section IDs to remove sections');
    return existing.map((section, index) => ({
      ...section,
      heading: edits[index].heading,
      text: edits[index].text,
    }));
  }

  const available = new Map(
    existing.map((section, index) => [wikiSectionId(section, index), section]),
  );
  return edits.map(({ sectionId, heading, text, citations }, index) => {
    if (
      citations &&
      new Set(citations.map(wikiCitationKey)).size !== citations.length
    )
      throw new BadRequestException('Wiki section sources must be distinct');
    if (sectionId === undefined) {
      if (!citations)
        throw new BadRequestException('New Wiki sections require sources');
      return {
        sectionId: latestRevision * maxWikiSections + index + 1,
        heading,
        text,
        citations,
      };
    }
    const prior = available.get(sectionId);
    if (!prior)
      throw new BadRequestException(
        'Wiki section IDs must be existing and distinct',
      );
    available.delete(sectionId);
    return {
      sectionId,
      heading,
      text,
      citations: citations ?? prior.citations,
    };
  });
}
