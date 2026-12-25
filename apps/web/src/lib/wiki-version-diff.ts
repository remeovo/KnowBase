import type { WikiCitation, WikiRevision } from '@/lib/api';
import { wikiCitationKey } from '@/lib/wiki-evidence';

type Section = WikiRevision['sections'][number];
type PositionedSection = { content: Section; position: number };

export function wikiCitationsChanged(
  before: WikiCitation[],
  after: WikiCitation[],
) {
  return (
    before.length !== after.length ||
    before.some(
      (source, index) =>
        wikiCitationKey(source) !== wikiCitationKey(after[index]),
    )
  );
}

export function alignWikiSections(before: Section[], after: Section[]) {
  const index = (sections: Section[]) =>
    new Map(
      sections.map(
        (content, offset) =>
          [
            content.sectionId ?? offset + 1,
            { content, position: offset + 1 },
          ] as const,
      ),
    );
  const left = index(before);
  const right = index(after);
  const sharedLeft = [...left.keys()].filter((id) => right.has(id));
  const sharedRight = [...right.keys()].filter((id) => left.has(id));
  const moved = new Set(
    sharedRight.filter((id, offset) => sharedLeft[offset] !== id),
  );
  return [...new Set([...right.keys(), ...left.keys()])].map((id) => {
    const previous: PositionedSection | undefined = left.get(id);
    const current: PositionedSection | undefined = right.get(id);
    return {
      id,
      previous,
      current,
      moved: moved.has(id),
      textChanged: Boolean(
        previous &&
        current &&
        (previous.content.heading !== current.content.heading ||
          previous.content.text !== current.content.text),
      ),
      sourcesChanged: Boolean(
        previous &&
        current &&
        wikiCitationsChanged(
          previous.content.citations,
          current.content.citations,
        ),
      ),
    };
  });
}

export type WikiTextRun = { text: string; changed: boolean };

function addRun(runs: WikiTextRun[], text: string, changed: boolean) {
  const last = runs.at(-1);
  if (last?.changed === changed) last.text += text;
  else runs.push({ text, changed });
}

export function wikiTextDiff(before: string, after: string) {
  const left: WikiTextRun[] = [];
  const right: WikiTextRun[] = [];
  if (before === after)
    return {
      left: [{ text: before, changed: false }],
      right: [{ text: after, changed: false }],
    };

  const original = Array.from(before);
  const updated = Array.from(after);
  const stride = updated.length + 1;
  const shared = new Uint16Array((original.length + 1) * stride);
  for (let oldIndex = original.length - 1; oldIndex >= 0; oldIndex--) {
    for (let newIndex = updated.length - 1; newIndex >= 0; newIndex--) {
      const cell = oldIndex * stride + newIndex;
      shared[cell] =
        original[oldIndex] === updated[newIndex]
          ? shared[cell + stride + 1] + 1
          : Math.max(shared[cell + stride], shared[cell + 1]);
    }
  }
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < original.length || newIndex < updated.length) {
    const oldCharacter = original[oldIndex];
    const newCharacter = updated[newIndex];
    const cell = oldIndex * stride + newIndex;
    if (oldCharacter === newCharacter) {
      addRun(left, oldCharacter, false);
      addRun(right, newCharacter, false);
      oldIndex++;
      newIndex++;
    } else if (
      newCharacter === undefined ||
      (oldCharacter !== undefined && shared[cell + stride] >= shared[cell + 1])
    ) {
      addRun(left, oldCharacter, true);
      oldIndex++;
    } else {
      addRun(right, newCharacter, true);
      newIndex++;
    }
  }
  return { left, right };
}
