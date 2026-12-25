import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { WikiCitation, WikiDraftSection } from '@/lib/api';

const maxSections = 8;
const maxCitations = 2;

interface SourceOption {
  key: string;
  label: string;
  citation: WikiCitation;
}

interface Section {
  id: number;
  heading: string;
  text: string;
  sourceKeys: string[];
}

function blankSection(id: number): Section {
  return { id, heading: '', text: '', sourceKeys: [] };
}

export function WikiManualDraftForm({
  sources,
  hasTitle,
  busy,
  saving,
  hidden,
  onSave,
}: {
  sources: SourceOption[];
  hasTitle: boolean;
  busy: boolean;
  saving: boolean;
  hidden: boolean;
  onSave: (sections: WikiDraftSection[]) => void;
}) {
  const nextId = useRef(2);
  const [sections, setSections] = useState([blankSection(1)]);
  const activeKeys = new Set(sources.map(({ key }) => key));
  const draft = sections.map(({ heading, text, sourceKeys }) => ({
    heading: heading.trim(),
    text: text.trim(),
    citations: sources
      .filter(({ key }) => sourceKeys.includes(key))
      .map(({ citation }) => citation),
  }));
  const ready =
    hasTitle &&
    draft.every(({ heading, text, citations }) =>
      Boolean(heading && text && citations.length),
    );

  function update(id: number, patch: Partial<Omit<Section, 'id'>>) {
    setSections((current) =>
      current.map((section) =>
        section.id === id ? { ...section, ...patch } : section,
      ),
    );
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hidden && ready && !busy) onSave(draft);
  }

  return (
    <form hidden={hidden} className="space-y-4" onSubmit={save}>
      <p className="text-xs text-muted-foreground">
        每节至少引用一段原文，最多两段。保存后由管理员核对并发布。
      </p>
      {sections.map(({ id, heading, text, sourceKeys }, index) => {
        const assigned = sourceKeys.filter((key) => activeKeys.has(key));
        return (
          <fieldset
            key={id}
            disabled={busy}
            className="min-w-0 space-y-3 rounded-lg border border-border border-l-2 border-l-primary/60 px-3 pb-3 sm:px-4"
          >
            <legend className="px-1.5 text-xs font-semibold text-muted-foreground">
              第 {index + 1} 节
            </legend>
            <label className="block space-y-1 text-sm">
              <span>小节标题</span>
              <Input
                value={heading}
                maxLength={100}
                onChange={(event) =>
                  update(id, { heading: event.target.value })
                }
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>正文</span>
              <Textarea
                rows={3}
                value={text}
                maxLength={2000}
                onChange={(event) => update(id, { text: event.target.value })}
              />
            </label>
            <fieldset className="min-w-0 space-y-2 border-t border-border pt-2">
              <legend className="pr-2 text-xs font-medium">本节引用</legend>
              {sources.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  请先在上方检索并勾选原文片段。
                </p>
              )}
              {sources.map(({ key, label }) => {
                const checked = assigned.includes(key);
                return (
                  <label key={key} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={checked}
                      disabled={!checked && assigned.length >= maxCitations}
                      onChange={() =>
                        update(id, {
                          sourceKeys: checked
                            ? assigned.filter((sourceKey) => sourceKey !== key)
                            : [...assigned, key],
                        })
                      }
                    />
                    <span className="min-w-0 break-words">{label}</span>
                  </label>
                );
              })}
            </fieldset>
            {sections.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`删除第 ${index + 1} 节`}
                onClick={() =>
                  setSections((current) =>
                    current.filter((section) => section.id !== id),
                  )
                }
              >
                删除本节
              </Button>
            )}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy || sections.length >= maxSections}
          onClick={() => {
            const id = nextId.current++;
            setSections((current) => [...current, blankSection(id)]);
          }}
        >
          添加小节
        </Button>
        <Button type="submit" disabled={!ready || busy}>
          {saving ? '正在保存…' : '保存手工草稿'}
        </Button>
      </div>
    </form>
  );
}
