import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { RequestFailure } from '@/components/request-failure';
import { wikiApi, type WikiBookSummary } from '@/lib/api';
import { useWikiCatalog } from '@/lib/use-wiki-catalog';
import { wikiReadingHref } from '@/lib/wiki-navigation';

const listPublished = (before?: string, signal?: AbortSignal) =>
  wikiApi.list('published', before, signal);

export function WikiRelatedPages({ pages }: { pages?: WikiBookSummary[] }) {
  if (!pages?.length) return null;
  return (
    <nav aria-label="相关知识页" className="space-y-2">
      <h2 className="text-sm font-semibold">相关知识页</h2>
      <ul className="flex flex-wrap gap-x-4 gap-y-2">
        {pages.map(({ id, title }) => (
          <li key={id} className="min-w-0">
            <Link
              to={wikiReadingHref(id)}
              className="break-words text-sm text-primary underline-offset-4 hover:underline"
            >
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function WikiRelatedPagePicker({
  sourceId,
  entries,
  onChange,
}: {
  sourceId: string;
  entries: WikiBookSummary[];
  onChange: (next: WikiBookSummary[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">相关知识页</h3>
      <p className="text-xs text-muted-foreground">
        链接只用于导航，不能代替原文引用。读者只会看到自己能打开的链接。
      </p>
      {entries.length > 0 && (
        <ul className="divide-y divide-border">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm"
            >
              <span className="min-w-0 break-words">{entry.title}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`移除链接 ${entry.title}`}
                onClick={() =>
                  onChange(entries.filter(({ id }) => id !== entry.id))
                }
              >
                移除
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        选择相关页
      </Button>
      {open && (
        <RelatedPageOptions
          sourceId={sourceId}
          entries={entries}
          onAdd={(entry) => onChange([...entries, entry])}
        />
      )}
    </div>
  );
}

function RelatedPageOptions({
  sourceId,
  entries,
  onAdd,
}: {
  sourceId: string;
  entries: WikiBookSummary[];
  onAdd: (entry: WikiBookSummary) => void;
}) {
  const catalog = useWikiCatalog(listPublished);
  const [selected, setSelected] = useState('');
  const options = catalog.items.filter(
    ({ id }) => id !== sourceId && !entries.some((entry) => entry.id === id),
  );
  return (
    <div className="space-y-2">
      <label className="block space-y-1 text-sm">
        <span>已发布的知识页</span>
        <select
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
          className="min-h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
        >
          <option value="">请选择知识页</option>
          {options.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!selected || entries.length >= 6}
        onClick={() => {
          const entry = options.find(({ id }) => id === selected);
          if (!entry) return;
          onAdd(entry);
          setSelected('');
        }}
      >
        添加链接
      </Button>
      {catalog.next && !catalog.failure && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={catalog.loadMore}
          disabled={catalog.loading}
        >
          加载更多
        </Button>
      )}
      {catalog.loading && (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取知识页…
        </p>
      )}
      {catalog.failure && (
        <RequestFailure
          title="无法读取可选知识页"
          failure={catalog.failure}
          onRetry={catalog.retry}
          onRefresh={catalog.retry}
        />
      )}
    </div>
  );
}
