import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { RequestFailure } from '@/components/request-failure';
import { WikiManualDraftForm } from '@/components/wiki-manual-draft-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  searchApi,
  wikiApi,
  type WikiDraftSection,
  type WikiRebuildContext,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { WikiSourceLink } from '@/components/wiki-source-link';
import { wikiStudioHref } from '@/lib/wiki-navigation';

import {
  collectWikiEvidence,
  wikiCitationKey as citationKey,
  type WikiEvidence,
} from '@/lib/wiki-evidence';

export function WikiDraftForm({
  rebuild,
}: {
  rebuild?: WikiRebuildContext & { id: string; onRefresh: () => void };
} = {}) {
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WikiEvidence[] | null>(null);
  const [selected, setSelected] = useState<WikiEvidence[]>([]);
  const [replaceDraft, setReplaceDraft] = useState(false);
  const [mode, setMode] = useState<'generate' | 'manual'>('generate');
  const [working, setWorking] = useState<
    'search' | 'generate' | 'create' | null
  >(null);
  const [error, setError] = useState<RequestFailureInfo | null>(null);
  const pending = useRef<AbortController | null>(null);
  const navigate = useNavigate();
  useEffect(() => () => pending.current?.abort(), []);

  async function run(
    action: NonNullable<typeof working>,
    work: (signal: AbortSignal) => Promise<void>,
  ) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setWorking(action);
    setError(null);
    try {
      await work(controller.signal);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const failure = requestFailure(reason);
      setError(
        action === 'create' && failure.code === 'NOT_FOUND'
          ? {
              ...failure,
              message: '有引用的原文已失效，请重新检索并选择可用的片段。',
            }
          : failure,
      );
    } finally {
      if (!controller.signal.aborted) setWorking(null);
      pending.current = null;
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.trim()) return;
    void run('search', async (signal) => {
      setResults(null);
      const response = await searchApi.hybrid(query.trim(), 8, signal);
      if (!signal.aborted) setResults(collectWikiEvidence(response.items));
    });
  }

  function generate() {
    void run('generate', async (signal) => {
      const sources = selected.map(({ documentId, reference }) => ({
        documentId,
        reference,
      }));
      const { id } = rebuild
        ? await wikiApi.rebuild(
            rebuild.id,
            {
              title: title.trim(),
              sources,
              stateVersion: rebuild.stateVersion,
              replaceDraft,
            },
            signal,
          )
        : await wikiApi.generate(title.trim(), sources, signal);
      if (!signal.aborted)
        navigate(wikiStudioHref(id, 'draft'), { replace: Boolean(rebuild) });
    });
  }

  function create(sections: WikiDraftSection[]) {
    void run('create', async (signal) => {
      const { id } = await wikiApi.createDraft(title.trim(), sections, signal);
      if (!signal.aborted) navigate(wikiStudioHref(id, 'draft'));
    });
  }

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5">
      <h2 className="font-semibold">
        {rebuild ? '选择新版原文' : '新建主题草稿'}
      </h2>
      {!rebuild && (
        <fieldset
          disabled={Boolean(working)}
          className="flex flex-wrap gap-x-5 gap-y-2 text-sm"
        >
          <legend className="mb-2 text-xs font-medium text-muted-foreground">
            起草方式
          </legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="wiki-draft-mode"
              checked={mode === 'generate'}
              onChange={() => setMode('generate')}
            />
            模型起草
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="wiki-draft-mode"
              checked={mode === 'manual'}
              onChange={() => setMode('manual')}
            />
            手工撰写
          </label>
        </fieldset>
      )}
      <label className="block space-y-1 text-sm">
        <span>主题标题</span>
        <Input
          value={title}
          maxLength={140}
          placeholder="例如：退款操作指南"
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <form onSubmit={search} className="space-y-1">
        <label htmlFor="wiki-source-query" className="text-sm">
          检索原文片段
        </label>
        <div className="flex gap-2">
          <Input
            id="wiki-source-query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!query.trim() || Boolean(working)}
          >
            查找资料
          </Button>
        </div>
      </form>
      {results?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          没有可引用的片段，试试其他关键词。
        </p>
      )}
      {results && results.length > 0 && (
        <ul className="divide-y divide-border border-y border-border">
          {results.map((source) => {
            const key = citationKey(source);
            const checked = selected.some((item) => citationKey(item) === key);
            return (
              <li key={key} className="py-3">
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={checked}
                    disabled={
                      Boolean(working) || (!checked && selected.length >= 4)
                    }
                    onChange={() =>
                      setSelected((items) =>
                        checked
                          ? items.filter((item) => citationKey(item) !== key)
                          : [...items, source],
                      )
                    }
                  />
                  <span>
                    {source.title}
                    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                      {source.content.slice(0, 220)}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-sm font-medium" aria-live="polite">
          已选原文 {selected.length} / 4
        </p>
        {selected.map((source) => (
          <div
            className="flex items-center justify-between gap-2"
            key={citationKey(source)}
          >
            <WikiSourceLink
              className="text-sm text-primary underline"
              documentId={source.documentId}
              reference={source.reference}
            >
              {source.title} · 片段 {source.reference.chunkIndex + 1}
            </WikiSourceLink>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={Boolean(working)}
              onClick={() =>
                setSelected((items) => items.filter((item) => item !== source))
              }
            >
              移除
            </Button>
          </div>
        ))}
        {(rebuild || mode === 'generate') && (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">
              生成会将所选摘录发送给当前配置的模型，并使用一次问答配额。草稿不会自动发布。
            </p>
            {rebuild?.hasDraft && (
              <label className="flex items-start gap-2 border-t border-border pt-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={replaceDraft}
                  disabled={Boolean(working)}
                  onChange={(event) => setReplaceDraft(event.target.checked)}
                />
                确认用重建结果替换当前草稿，原草稿仍保留在版本历史中。
              </label>
            )}
            <Button
              type="button"
              disabled={
                Boolean(working) ||
                !title.trim() ||
                !selected.length ||
                (rebuild?.hasDraft && !replaceDraft)
              }
              onClick={generate}
            >
              {working === 'generate'
                ? '正在生成…'
                : rebuild
                  ? '重建草稿'
                  : '生成草稿'}
            </Button>
          </>
        )}
      </div>
      {!rebuild && (
        <WikiManualDraftForm
          hidden={mode !== 'manual'}
          sources={selected.map(({ documentId, reference, title }) => ({
            key: citationKey({ documentId, reference }),
            label: `${title} · 片段 ${reference.chunkIndex + 1}`,
            citation: { documentId, reference },
          }))}
          hasTitle={Boolean(title.trim())}
          busy={Boolean(working)}
          saving={working === 'create'}
          onSave={create}
        />
      )}
      {error && (
        <RequestFailure
          title="操作未完成"
          failure={error}
          onRefresh={rebuild?.onRefresh}
        />
      )}
    </section>
  );
}
