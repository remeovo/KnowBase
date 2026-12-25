import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { searchApi, type WikiCitation } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { sourceHref } from '@/lib/source-href';
import {
  collectWikiEvidence,
  wikiCitationKey,
  type WikiEvidence,
} from '@/lib/wiki-evidence';

const maxCitations = 2;

export function WikiSectionEvidence({
  citations,
  onChange,
}: {
  citations: WikiCitation[];
  onChange: (citations: WikiCitation[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const pickerId = useId();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          本节原文 · {citations.length} / {maxCitations}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={pickerId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? '收起原文搜索' : '选择原文片段'}
        </Button>
      </div>
      {citations.length === 0 && (
        <p className="text-xs text-muted-foreground">
          保存前至少选择一个原文片段。
        </p>
      )}
      {citations.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="本节原文">
          {citations.map((source, index) => (
            <li
              key={`${wikiCitationKey(source)}:${index}`}
              className="flex items-center gap-1 rounded-md border border-border pl-2"
            >
              <Link
                to={sourceHref(source.documentId, undefined, source.reference)}
                target="_blank"
                rel="noopener"
                className="text-xs text-primary hover:underline"
              >
                查看原文 {index + 1}
              </Link>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`移除原文 ${index + 1}`}
                onClick={() =>
                  onChange(
                    citations.filter((_, position) => position !== index),
                  )
                }
              >
                移除
              </Button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <WikiSectionSourcePicker
          id={pickerId}
          citations={citations}
          onSelect={({ documentId, reference }) =>
            onChange([...citations, { documentId, reference }])
          }
        />
      )}
    </div>
  );
}

function WikiSectionSourcePicker({
  id,
  citations,
  onSelect,
}: {
  id: string;
  citations: WikiCitation[];
  onSelect: (source: WikiEvidence) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<WikiEvidence[]>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function search() {
    const term = query.trim();
    if (!term || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setItems(undefined);
    setFailure(undefined);
    try {
      const result = await searchApi.hybrid(term, 8, controller.signal);
      if (!controller.signal.aborted)
        setItems(collectWikiEvidence(result.items));
    } catch (error) {
      if (!controller.signal.aborted) setFailure(requestFailure(error));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const selected = new Set(citations.map(wikiCitationKey));
  return (
    <div id={id} className="space-y-2 rounded-md bg-muted/35 p-3">
      <label htmlFor={`${id}-query`} className="text-sm">
        检索本节原文
      </label>
      <div className="flex gap-2">
        <Input
          id={`${id}-query`}
          value={query}
          maxLength={500}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void search();
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!query.trim() || loading}
          onClick={() => void search()}
        >
          查找片段
        </Button>
      </div>
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          正在查找原文…
        </p>
      )}
      {failure && (
        <RequestFailure
          title="无法查找原文片段"
          failure={failure}
          onRetry={() => void search()}
        />
      )}
      {items?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          没有可引用的片段，试试其他关键词。
        </p>
      )}
      {items && items.length > 0 && (
        <ul aria-label="可引用片段" className="divide-y divide-border">
          {items.map((source) => {
            const key = wikiCitationKey(source);
            const picked = selected.has(key);
            return (
              <li
                key={key}
                className="flex flex-wrap items-start justify-between gap-2 py-2"
              >
                <div className="min-w-0 flex-1 basis-48 break-words text-sm">
                  <Link
                    to={sourceHref(
                      source.documentId,
                      undefined,
                      source.reference,
                    )}
                    target="_blank"
                    rel="noopener"
                    className="text-primary hover:underline"
                  >
                    {source.title} · 片段 {source.reference.chunkIndex + 1}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {source.content.slice(0, 220)}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={picked || citations.length >= maxCitations}
                  onClick={() => onSelect(source)}
                >
                  {picked ? '已引用' : '引用此片段'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {citations.length >= maxCitations && (
        <p className="text-xs text-muted-foreground">
          已满两条。要替换引用，请先移除其中一条。
        </p>
      )}
    </div>
  );
}
