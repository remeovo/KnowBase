import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  WikiDraftSectionEditor,
  wikiDraftField,
} from '@/components/wiki-draft-section-editor';
import type {
  WikiCitation,
  WikiLinkChanges,
  WikiPage,
  WikiSectionEdit,
} from '@/lib/api';
import { WikiRelatedPagePicker } from '@/components/wiki-related-pages';

const maxSections = 8;
type DraftSection = WikiSectionEdit & {
  key: number;
  citations: WikiCitation[];
  citationsChanged?: boolean;
};

export function WikiDraftEditor({
  page,
  busy,
  onSave,
  onCancel,
}: {
  page: WikiPage;
  busy: boolean;
  onSave: (
    title: string,
    sections: WikiSectionEdit[],
    links?: WikiLinkChanges,
  ) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(page.title);
  const sequence = useRef(0);
  const [sections, setSections] = useState<DraftSection[]>(() =>
    page.sections.map((section, index) => ({
      ...section,
      sectionId: section.sectionId ?? index + 1,
      key: index + 1,
    })),
  );
  const [related, setRelated] = useState(page.relatedPages ?? []);

  const incomplete = sections.some(
    ({ heading, text, citations }) =>
      !heading.trim() || !text.trim() || !citations.length,
  );

  function change(
    key: number,
    fields: Partial<
      Pick<DraftSection, 'heading' | 'text' | 'citations' | 'citationsChanged'>
    >,
  ) {
    setSections((previous) =>
      previous.map((section) =>
        section.key === key ? { ...section, ...fields } : section,
      ),
    );
  }

  function move(key: number, offset: number) {
    setSections((previous) => {
      const index = previous.findIndex((section) => section.key === key);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= previous.length) return previous;
      const reordered = [...previous];
      [reordered[index], reordered[target]] = [
        reordered[target],
        reordered[index],
      ];
      return reordered;
    });
  }

  function addSection() {
    const key = --sequence.current;
    setSections((previous) =>
      previous.length < maxSections
        ? [...previous, { key, heading: '', text: '', citations: [] }]
        : previous,
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !title.trim() || incomplete) return;
    const original = new Set(page.relatedPages?.map(({ id }) => id));
    const current = new Set(related.map(({ id }) => id));
    const addRelatedPageIds = [...current].filter((id) => !original.has(id));
    const removeRelatedPageIds = [...original].filter((id) => !current.has(id));
    onSave(
      title,
      sections.map(
        ({ sectionId, heading, text, citations, citationsChanged }) => ({
          ...(sectionId === undefined ? {} : { sectionId }),
          heading,
          text,
          ...(sectionId === undefined || citationsChanged ? { citations } : {}),
        }),
      ),
      addRelatedPageIds.length || removeRelatedPageIds.length
        ? { addRelatedPageIds, removeRelatedPageIds }
        : undefined,
    );
  }

  return (
    <form
      className="max-w-3xl space-y-4 rounded-xl border border-border bg-card p-5"
      onSubmit={submit}
    >
      <h2 className="font-semibold">编辑草稿</h2>
      <p className="text-sm text-muted-foreground">
        保存不会改变阅读版。移动小节保留原链接；增删或替换引用后，历史来源仍须授权。
      </p>
      <fieldset className="space-y-4" disabled={busy}>
        <label className="block space-y-1 text-sm">
          <span>知识页标题</span>
          <input
            className={wikiDraftField}
            required
            maxLength={140}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {sections.map((section, index) => (
          <WikiDraftSectionEditor
            key={section.key}
            section={section}
            index={index}
            count={sections.length}
            onText={(field, value) => change(section.key, { [field]: value })}
            onMove={(offset) => move(section.key, offset)}
            onRemove={() =>
              setSections((previous) =>
                previous.length > 1
                  ? previous.filter(({ key }) => key !== section.key)
                  : previous,
              )
            }
            onCitations={(citations) =>
              change(section.key, { citations, citationsChanged: true })
            }
          />
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={sections.length >= maxSections}
            onClick={addSection}
          >
            新增小节
          </Button>
          <span className="text-xs text-muted-foreground">
            {sections.length} / {maxSections} 节
          </span>
        </div>
        <WikiRelatedPagePicker
          sourceId={page.id}
          entries={related}
          onChange={setRelated}
        />
        <div className="flex gap-2">
          <Button type="submit" disabled={!title.trim() || incomplete}>
            保存为新草稿
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            取消编辑
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
