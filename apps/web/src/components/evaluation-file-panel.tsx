import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { RequestFailure } from '@/components/request-failure';
import {
  evaluationApi,
  type EvaluationFile,
  type EvaluationFileSummary,
} from '@/lib/api';
import {
  ApiError,
  requestFailure,
  type RequestFailureInfo,
} from '@/lib/api-error';

function download(file: EvaluationFile) {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: 'application/json' }),
  );
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function EvaluationFilePanel({
  summary,
}: {
  summary: EvaluationFileSummary;
}) {
  const editorId = useId();
  const [open, setOpen] = useState(summary.editable);
  const [file, setFile] = useState<EvaluationFile>();
  const [content, setContent] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [saveMessage, setSaveMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const [failedSave, setFailedSave] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void evaluationApi.read(summary.name, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setFile(next);
        setContent(next.content);
      },
      (error) => {
        if (!controller.signal.aborted) setFailure(requestFailure(error));
      },
    );
    return () => controller.abort();
  }, [summary.name, open, attempt]);

  const reload = () => {
    setFile(undefined);
    setFailure(undefined);
    setConflict(false);
    setSaveMessage('');
    setAttempt((value) => value + 1);
  };
  const save = async () => {
    if (!file || saving) return;
    setSaving(true);
    setSaveMessage('');
    try {
      const next = await evaluationApi.save(file.name, file.revision, content);
      setFile(next);
      setContent(next.content);
      setFailedSave(false);
      setSaveMessage(`已保存草稿 · 修订 ${next.revision}`);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : null;
      setFailedSave(true);
      setConflict(status === 409);
      setSaveMessage(
        status === 409
          ? '草稿已被更新。请先下载当前编辑，再载入最新修订。'
          : status === 400 || status === 413
            ? '请检查 JSON、用例编号是否唯一，以及文件大小。'
            : requestFailure(error).message,
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4 rounded-xl border p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-mono text-sm font-semibold">{summary.name}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {summary.editable
              ? file?.revision
                ? `草稿 · 修订 ${file.revision}`
                : '回归用例 · 保存后生成草稿'
              : 'CI 锁定基线 · 只读'}
          </p>
        </div>
        {!summary.editable && (
          <Button
            size="sm"
            variant="outline"
            aria-expanded={open}
            onClick={() => {
              if (open) setFile(undefined);
              setFailure(undefined);
              setOpen(!open);
            }}
          >
            {open ? '收起基线' : '查看基线'}
          </Button>
        )}
      </div>
      {open && failure && (
        <RequestFailure
          title="无法读取文件"
          failure={failure}
          onRetry={reload}
        />
      )}
      {open && !file && !failure && (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取文件…
        </p>
      )}
      {open && file && (
        <>
          <label htmlFor={editorId} className="sr-only">
            {file.name} 内容
          </label>
          <textarea
            id={editorId}
            className="block h-72 w-full rounded-lg border bg-secondary/40 p-3 font-mono text-xs leading-6"
            value={content}
            readOnly={!file.editable || saving}
            onChange={(event) => setContent(event.target.value)}
            spellCheck={false}
          />
          <div className="flex flex-wrap items-center gap-2">
            {file.editable && (
              <Button
                size="sm"
                disabled={saving || conflict || file.content === content}
                onClick={() => void save()}
              >
                {saving ? '正在保存…' : '保存草稿'}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => download({ ...file, content })}
            >
              下载 JSON
            </Button>
            {conflict && (
              <Button size="sm" variant="outline" onClick={reload}>
                载入最新修订
              </Button>
            )}
          </div>
          {saveMessage && (
            <p
              role={failedSave ? 'alert' : 'status'}
              className="text-sm text-muted-foreground"
            >
              {saveMessage}
            </p>
          )}
        </>
      )}
    </section>
  );
}
