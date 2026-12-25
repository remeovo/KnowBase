import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RequestFailure } from '@/components/request-failure';
import { wikiBooksApi, type WikiManagedBook } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { listUnfiledWikiPages, useWikiCatalog } from '@/lib/use-wiki-catalog';

type Entry = WikiManagedBook['entries'][number];
const maxEntries = 16;

export function WikiBookEditor({
  initial,
  onSaved,
  onRefresh,
}: {
  initial?: WikiManagedBook;
  onSaved: (id: string) => void;
  onRefresh: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [entries, setEntries] = useState<Entry[]>(initial?.entries ?? []);
  const [structureVersion, setStructureVersion] = useState(
    initial?.structureVersion ?? 1,
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [saved, setSaved] = useState(false);
  const [selected, setSelected] = useState('');
  const released = useRef(false);
  const candidates = useWikiCatalog(listUnfiledWikiPages);
  const eligible = candidates.items.filter(
    ({ id }) => !entries.some((entry) => entry.id === id),
  );

  useEffect(() => {
    released.current = false;
    return () => {
      released.current = true;
    };
  }, []);

  function arrange(updated: Entry[]) {
    setEntries(updated);
    setSaved(false);
  }

  function shift(index: number, offset: number) {
    const target = index + offset;
    if (target < 0 || target >= entries.length) return;
    const ordered = [...entries];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    arrange(ordered);
  }

  function include() {
    const entry = eligible.find((item) => item.id === selected);
    if (!entry || entries.length >= maxEntries) return;
    arrange([...entries, { id: entry.id, title: entry.title }]);
    setSelected('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !title.trim() || failure?.code === 'CONFLICT') return;
    setBusy(true);
    setSaved(false);
    setFailure(undefined);
    try {
      const result = await wikiBooksApi.save(
        {
          title: title.trim(),
          description: description.trim(),
          pageIds: entries.map(({ id }) => id),
        },
        initial ? { id: initial.id, structureVersion } : undefined,
      );
      if (released.current) return;
      setStructureVersion(result.structureVersion);
      setSaved(true);
      candidates.reload();
      onSaved(result.id);
    } catch (reason) {
      if (!released.current) setFailure(requestFailure(reason));
    } finally {
      if (!released.current) setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-5"
    >
      <h2 className="font-semibold">{initial ? '编排手册目录' : '新建手册'}</h2>
      <fieldset disabled={busy} className="space-y-4">
        <label className="block space-y-1 text-sm">
          <span>手册名称</span>
          <Input
            required
            maxLength={140}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>手册简介</span>
          <textarea
            rows={3}
            maxLength={500}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              setSaved(false);
            }}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          />
        </label>

        <div className="space-y-2">
          <label className="block space-y-1 text-sm">
            <span>选择已发布的独立知识页</span>
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              className="min-h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="">请选择篇目</option>
              {eligible.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!selected || entries.length >= maxEntries}
              onClick={include}
            >
              加入目录
            </Button>
            {candidates.next && !candidates.failure && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={candidates.loading}
                onClick={candidates.loadMore}
              >
                加载更多知识页
              </Button>
            )}
          </div>
          {candidates.loading && (
            <p role="status" className="text-xs text-muted-foreground">
              正在读取可选篇目…
            </p>
          )}
          {candidates.failure && (
            <RequestFailure
              title="无法读取可选篇目"
              failure={candidates.failure}
              onRetry={candidates.retry}
              onRefresh={candidates.retry}
            />
          )}
        </div>

        <div className="border-t border-border pt-3">
          <h3 className="text-sm font-semibold">
            阅读顺序{' '}
            <span className="font-normal text-muted-foreground">
              {entries.length} / {maxEntries}
            </span>
          </h3>
          {!entries.length && (
            <p className="pt-2 text-sm text-muted-foreground">
              空手册不会出现在读者目录。
            </p>
          )}
          <ol className="mt-2 divide-y divide-border" aria-label="已选篇目">
            {entries.map((entry, index) => {
              const label = entry.title ?? '不可阅读的篇目';
              return (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <span className="min-w-0 break-words">
                    <span className="mr-2 text-muted-foreground">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    {label}
                  </span>
                  <span className="flex flex-wrap gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`上移 ${label}`}
                      disabled={index === 0}
                      onClick={() => shift(index, -1)}
                    >
                      上移
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`下移 ${label}`}
                      disabled={index === entries.length - 1}
                      onClick={() => shift(index, 1)}
                    >
                      下移
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`移除 ${label}`}
                      onClick={() =>
                        arrange(entries.filter(({ id }) => id !== entry.id))
                      }
                    >
                      移除
                    </Button>
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="mt-3 text-xs text-muted-foreground">
            移出目录不会撤回知识页。读者只能看到自己有权阅读的篇目。
          </p>
        </div>
        <Button
          type="submit"
          disabled={!title.trim() || failure?.code === 'CONFLICT'}
        >
          {busy ? '正在保存…' : '保存手册'}
        </Button>
      </fieldset>
      {saved && (
        <p role="status" className="text-sm text-primary">
          手册已保存。
        </p>
      )}
      {failure && (
        <RequestFailure
          title="未能保存手册"
          failure={failure}
          onRefresh={() => {
            setFailure(undefined);
            candidates.reload();
            onRefresh();
          }}
        />
      )}
    </form>
  );
}
