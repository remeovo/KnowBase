import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { SourceImageGallery } from '@/components/source-image-gallery';
import { DocumentResource } from '@/components/document-resource';
import { RequestFailure } from '@/components/request-failure';
import { documentsApi, type ResolvedSource } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

function locationLabel(location: ResolvedSource['location']): string {
  switch (location.kind) {
    case 'pdf':
      return `第 ${[location.page, ...(location.continuationPages ?? [])].join('、')} 页`;
    case 'slide':
      return `第 ${location.slide} 张幻灯片`;
    case 'sheet':
      return location.cellRange
        ? `工作表 ${location.sheet} · ${location.cellRange}`
        : `工作表 ${location.sheet}`;
    case 'web-snapshot':
      return `网页快照 · #${location.anchor}`;
    case 'original':
      return '页码或位置未知，请在原件中核对。';
  }
}

export function SourcePage() {
  const { id } = useParams<{ id: string }>();
  const { key, search } = useLocation();
  return id ? <SourceDetail key={key} id={id} search={search} /> : null;
}

function SourceDetail({ id, search }: { id: string; search: string }) {
  const [attempt, setAttempt] = useState(0);
  const [selectedPage, setSelectedPage] = useState<number>();
  const [result, setResult] = useState<{
    source?: ResolvedSource;
    error?: RequestFailureInfo;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    void documentsApi.resolveSource(id, search, controller.signal).then(
      (source) => {
        if (!controller.signal.aborted) setResult({ source });
      },
      (error) => {
        if (!controller.signal.aborted)
          setResult({ error: requestFailure(error) });
      },
    );
    return () => controller.abort();
  }, [id, search, attempt]);

  if (!result) return <p>正在读取引用来源…</p>;
  if (result.error) {
    const failure =
      result.error.code === 'CONFLICT'
        ? { ...result.error, message: '引用来源已更新，请重新检索或提问。' }
        : result.error;
    return (
      <RequestFailure
        title="无法打开引用来源"
        failure={failure}
        onRetry={() => {
          setResult(undefined);
          setAttempt((value) => value + 1);
        }}
      />
    );
  }
  const source = result.source;
  if (!source) return null;
  const pdf = source.location.kind === 'pdf' ? source.location : undefined;
  return (
    <section>
      <h1 className="break-all text-2xl font-semibold">{source.title}</h1>
      <p className="mb-4 mt-2 text-sm text-muted-foreground">
        v{source.version} · {locationLabel(source.location)}
      </p>
      <Link
        className="mb-4 inline-block text-sm underline"
        to={`/documents/${id}`}
      >
        查看文档与解析证据
      </Link>
      {pdf?.continuationPages?.length ? (
        <div className="mb-3 flex gap-2">
          {[pdf.page, ...pdf.continuationPages].map((page) => (
            <button
              key={page}
              type="button"
              className="rounded border px-2 py-1 text-sm aria-pressed:bg-muted"
              aria-pressed={page === (selectedPage ?? pdf.page)}
              onClick={() => setSelectedPage(page)}
            >
              第 {page} 页
            </button>
          ))}
        </div>
      ) : null}
      {source.excerpt && (
        <section
          className="mb-4 rounded border p-3"
          aria-label="引用原文片段"
        >
          <h2 className="font-medium">引用原文片段</h2>
          <p className="whitespace-pre-wrap text-sm">{source.excerpt}</p>
        </section>
      )}
      <SourceImageGallery
        images={(source.images ?? []).filter(
          (image) => image.objectKey !== source.storageKey,
        )}
      />
      <DocumentResource
        objectKey={source.storageKey}
        mimeType={source.mimeType}
        excerpt={
          pdf?.continuationPages?.length ? undefined : source.excerpt
        }
        page={selectedPage ?? pdf?.page}
      />
    </section>
  );
}
