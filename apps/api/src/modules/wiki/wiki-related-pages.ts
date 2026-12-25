import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { workspaceId } from '../workspaces/workspace-context';
import type { EditWikiDraftDto } from './wiki-draft.dto';
import type { WikiPage, WikiPageStore } from './wiki-page.store';
import type { WikiSourcesService } from './wiki-sources.service';

export async function visibleWikiLinks(
  ids: readonly string[],
  user: AuthUser,
  pages: WikiPageStore,
  sources: WikiSourcesService,
) {
  if (!ids.length) return [];
  const visible = [];
  const check = sources.visibilityCheck(user);
  for (const target of await pages.publications(ids, workspaceId(user))) {
    if (await check(target, target.inputSources))
      visible.push({ id: target.id, title: target.title });
  }
  return visible;
}

export async function editWikiLinks(
  source: WikiPage,
  input: EditWikiDraftDto,
  user: AuthUser,
  pages: WikiPageStore,
  sources: WikiSourcesService,
) {
  if (!input.addRelatedPageIds && !input.removeRelatedPageIds)
    return source.relatedPageIds;
  const existing = source.relatedPageIds ?? [];
  const remove = new Set(
    input.removeRelatedPageIds?.map((id) => id.toLowerCase()),
  );
  const requested = [
    ...new Set(input.addRelatedPageIds?.map((id) => id.toLowerCase())),
  ];
  if (requested.includes(source.id) || requested.some((id) => remove.has(id)))
    throw new BadRequestException('Invalid related Wiki page');
  const added = requested.filter((id) => !existing.includes(id));
  const next = [...existing.filter((id) => !remove.has(id)), ...added];
  if (next.length > 6)
    throw new BadRequestException('Too many related Wiki pages');
  if (
    (await visibleWikiLinks(added, user, pages, sources)).length !==
    added.length
  )
    throw new NotFoundException('Related Wiki page is unavailable');
  return next;
}
