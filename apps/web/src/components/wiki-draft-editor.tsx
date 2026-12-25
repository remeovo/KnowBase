import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import type { WikiLinkChanges, WikiPage, WikiSectionEdit } from '@/lib/api';
import { WikiRelatedPagePicker } from '@/components/wiki-related-pages';
import { sourceHref } from '@/lib/source-href';

const field =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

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
  const [sections, setSections] = useState(() =>
    page.sections.map((section, index) => ({
      ...section,
      sectionId: section.sectionId ?? index + 1,
    })),
  );
  const [related, setRelated] = useState(page.relatedPages ?? []);

  function change(sectionId: number, field: 'heading' | 'text', value: string) {
    setSections((previous) =>
      previous.map((section) =>
        section.sectionId === sectionId
          ? { ...section, [field]: value }
          : section,
      ),
    );
  }

  function move(sectionId: number, offset: number) {
    setSections((previous) => {
      const index = previous.findIndex(
        (section) => section.sectionId === sectionId,
      );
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

  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      busy ||
      !title.trim() ||
      sections.some(({ heading, text }) => !heading.trim() || !text.trim())
    )
      return;
    const original = new Set(page.relatedPages?.map(({ id }) => id));
    const current = new Set(related.map(({ id }) => id));
    const addRelatedPageIds = [...current].filter((id) => !original.has(id));
    const removeRelatedPageIds = [...original].filter((id) => !current.has(id));
    onSave(
      title,
      sections.map(({ sectionId, heading, text }) => ({
        sectionId,
        heading,
        text,
      })),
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
        保存会创建新版本，不影响已发布版本。小节移动时，原文引用和旧链接仍跟随这一节。
      </p>
      <fieldset className="space-y-4" disabled={busy}>
        <label className="block space-y-1 text-sm">
          <span>知识页标题</span>
          <input
            className={field}
            required
            maxLength={140}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {sections.map(({ heading, text, sectionId, citations }, index) => (
          <div
            key={sectionId}
            className="space-y-2 border-t border-border pt-4"
            role="group"
            aria-label={`第 ${index + 1} 节`}
          >
            {sections.length > 1 && (
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === 0}
                  aria-label={`上移第 ${index + 1} 节`}
                  onClick={() => move(sectionId, -1)}
                >
                  上移
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={index === sections.length - 1}
                  aria-label={`下移第 ${index + 1} 节`}
                  onClick={() => move(sectionId, 1)}
                >
                  下移
                </Button>
              </div>
            )}
            <label className="block space-y-1 text-sm">
              <span>第 {index + 1} 节标题</span>
              <input
                className={field}
                required
                maxLength={100}
                value={heading}
                onChange={(event) =>
                  change(sectionId, 'heading', event.target.value)
                }
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>第 {index + 1} 节正文</span>
              <textarea
                className={field}
                rows={4}
                required
                maxLength={2000}
                value={text}
                onChange={(event) =>
                  change(sectionId, 'text', event.target.value)
                }
              />
            </label>
            <ul className="flex flex-wrap gap-3" aria-label="本节原文">
              {citations.map(({ documentId, reference }, cite) => (
                <li key={cite}>
                  <Link
                    to={sourceHref(documentId, undefined, reference)}
                    target="_blank"
                    rel="noopener"
                    className="text-xs text-primary hover:underline"
                  >
                    查看原文 {cite + 1}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <WikiRelatedPagePicker
          sourceId={page.id}
          entries={related}
          onChange={setRelated}
        />
        <div className="flex gap-2">
          <Button type="submit">保存为新草稿</Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            取消编辑
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
