import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RequestFailure } from '@/components/request-failure';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WikiSourceLink } from '@/components/wiki-source-link';
import { searchApi, type WikiCitation } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import {
  collectWikiEvidence,
  wikiCitationKey,
  type WikiEvidence,
} from '@/lib/wiki-evidence';

export function TravelPolicySourcePicker({
  selected,
  onSelect,
  disabled,
}: {
  selected?: WikiCitation;
  onSelect: (evidence: WikiEvidence) => void;
  disabled: boolean;
}) {
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<WikiEvidence[]>();
  const [error, setError] = useState<RequestFailureInfo>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function search(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled || !keyword.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(undefined);
    setResults(undefined);
    try {
      const response = await searchApi.hybrid(
        keyword.trim(),
        6,
        controller.signal,
      );
      if (!controller.signal.aborted)
        setResults(collectWikiEvidence(response.items));
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestFailure(reason));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <form className="flex items-end gap-2" onSubmit={search}>
        <label className="flex-1 space-y-1 text-sm">
          <span>原文关键词</span>
          <Input
            value={keyword}
            maxLength={120}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={disabled || busy || !keyword.trim()}
        >
          {busy ? '查找中…' : '查找片段'}
        </Button>
      </form>
      {error && <RequestFailure title="无法查找原文片段" failure={error} />}
      {results?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          没有可引用片段，请更换关键词。
        </p>
      )}
      {results?.length ? (
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border px-3">
          {results.map((item) => {
            const key = wikiCitationKey(item);
            return (
              <li key={key} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <WikiSourceLink
                    {...item}
                    className="text-sm font-medium text-primary underline"
                  >
                    {item.title}
                  </WikiSourceLink>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    disabled={
                      disabled ||
                      (selected && key === wikiCitationKey(selected))
                    }
                    onClick={() => onSelect(item)}
                  >
                    {selected && key === wikiCitationKey(selected)
                      ? '已选择'
                      : '使用此片段'}
                  </Button>
                </div>
                <p className="line-clamp-2 text-sm text-muted-foreground">
                  {item.content}
                </p>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
