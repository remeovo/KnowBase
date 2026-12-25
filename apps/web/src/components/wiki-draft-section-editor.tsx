import { Button } from '@/components/ui/button';
import { WikiSectionEvidence } from '@/components/wiki-section-evidence';
import type { WikiCitation } from '@/lib/api';

export const wikiDraftField =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';

export function WikiDraftSectionEditor({
  section,
  index,
  count,
  onText,
  onMove,
  onRemove,
  onCitations,
}: {
  section: { heading: string; text: string; citations: WikiCitation[] };
  index: number;
  count: number;
  onText: (field: 'heading' | 'text', value: string) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
  onCitations: (citations: WikiCitation[]) => void;
}) {
  const label = `第 ${index + 1} 节`;
  return (
    <div
      className="space-y-2 border-t border-border pt-4"
      role="group"
      aria-label={label}
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={index === 0}
          aria-label={`上移${label}`}
          onClick={() => onMove(-1)}
        >
          上移
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={index === count - 1}
          aria-label={`下移${label}`}
          onClick={() => onMove(1)}
        >
          下移
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={count === 1}
          aria-label={`删除${label}`}
          onClick={onRemove}
        >
          删除
        </Button>
      </div>
      <label className="block space-y-1 text-sm">
        <span>{label}标题</span>
        <input
          className={wikiDraftField}
          required
          maxLength={100}
          value={section.heading}
          onChange={(event) => onText('heading', event.target.value)}
        />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{label}正文</span>
        <textarea
          className={wikiDraftField}
          rows={4}
          required
          maxLength={2000}
          value={section.text}
          onChange={(event) => onText('text', event.target.value)}
        />
      </label>
      <WikiSectionEvidence
        citations={section.citations}
        onChange={onCitations}
      />
    </div>
  );
}
