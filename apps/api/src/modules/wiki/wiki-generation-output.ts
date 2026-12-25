import { BadGatewayException } from '@nestjs/common';
import {
  maxWikiSections,
  type WikiCitationDto,
  type WikiDraftDto,
} from './wiki-draft.dto';

export function wikiModelSections(
  output: string,
  sources: readonly WikiCitationDto[],
): WikiDraftDto['sections'] {
  const invalid = () => new BadGatewayException('Wiki draft format is invalid');
  let result: unknown;
  try {
    result = JSON.parse(
      output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu, '$1'),
    );
  } catch {
    throw invalid();
  }
  if (
    !Array.isArray(result) ||
    !result.length ||
    result.length > maxWikiSections
  )
    throw invalid();
  return result.map((section: unknown) => {
    if (!section || typeof section !== 'object') throw invalid();
    const { heading, text, citations } = section as Record<string, unknown>;
    if (
      typeof heading !== 'string' ||
      !heading.trim() ||
      heading.trim().length > 100 ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.trim().length > 2000 ||
      !Array.isArray(citations) ||
      !citations.length ||
      citations.length > 2 ||
      new Set(citations).size !== citations.length ||
      citations.some(
        (cite: unknown) =>
          typeof cite !== 'number' ||
          !Number.isInteger(cite) ||
          cite < 1 ||
          cite > sources.length,
      )
    )
      throw invalid();
    return {
      heading: heading.trim(),
      text: text.trim(),
      citations: citations.map((cite: number) => sources[cite - 1]),
    };
  });
}
