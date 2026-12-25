import { useRef, useState, type FormEvent } from 'react';
import {
  answerFeedbackApi,
  type FeedbackCase,
  type RegressionEvidenceInput,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { RequestFailure } from './request-failure';

export function FeedbackRegressionExport({
  item,
  template,
}: {
  item: FeedbackCase;
  template: 'revision' | 'permission';
}) {
  const permission = template === 'permission';
  const title = permission ? '生成权限回归用例' : '生成换版回归用例';
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    const input: RegressionEvidenceInput = {
      revision: item.revision,
      slug: field('slug'),
      question: field('question'),
      currentExcerpt: field('currentExcerpt'),
      quote: field('quote'),
      expectedAnswer: field('expectedAnswer'),
    };
    submitting.current = true;
    setBusy(true);
    setExported(false);
    setFailure(undefined);
    try {
      const fixture = permission
        ? await answerFeedbackApi.exportPermissionRegression(item.id, input)
        : await answerFeedbackApi.exportRegressionCase(item.id, {
            ...input,
            previousExcerpt: field('previousExcerpt'),
            visibility: field('visibility') === 'TEAM' ? 'TEAM' : 'PUBLIC',
          });
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(fixture, null, 2) + '\n'], {
          type: 'application/json',
        }),
      );
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `feedback-${input.slug}${permission ? '-permissions' : ''}.json`;
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setExported(true);
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <details className="space-y-3 border-t border-border pt-4">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <p className="text-sm text-muted-foreground">
        {permission
          ? '用虚构的团队文档生成同组可答、外组无权和发布前撤权三条对照用例。'
          : '用虚构的问题和文档片段重建旧版被召回的情形。生成的 JSON 可用于离线回放。'}
      </p>
      <form
        aria-label={title}
        className="space-y-3"
        onSubmit={(event) => void submit(event)}
      >
        <label className="block space-y-1 text-sm">
          用例标识
          <Input
            name="slug"
            required
            pattern="[a-z][a-z0-9\-]{2,59}"
            placeholder={permission ? 'team-policy' : 'policy-revision'}
          />
        </label>
        <label className="block space-y-1 text-sm">
          脱敏后的问题
          <Input name="question" required maxLength={1000} />
        </label>
        {!permission && (
          <label className="block space-y-1 text-sm">
            旧版文档片段
            <Textarea name="previousExcerpt" required maxLength={1500} />
          </label>
        )}
        <label className="block space-y-1 text-sm">
          {permission ? '团队文档片段' : '新版文档片段'}
          <Textarea name="currentExcerpt" required maxLength={1500} />
        </label>
        <label className="block space-y-1 text-sm">
          预期引用原句
          <Input name="quote" required maxLength={300} />
        </label>
        <label className="block space-y-1 text-sm">
          预期结论
          <Textarea name="expectedAnswer" required maxLength={600} />
        </label>
        {!permission && (
          <label className="block space-y-1 text-sm">
            模拟文档权限
            <select
              name="visibility"
              className="block rounded-md border border-input bg-background px-2 py-1"
            >
              <option value="PUBLIC">公开文档</option>
              <option value="TEAM">同团队可见</option>
            </select>
          </label>
        )}
        {failure && (
          <RequestFailure title="无法生成用例" failure={failure} />
        )}
        {exported && (
          <p role="status" className="text-sm">
            已生成用例 JSON
          </p>
        )}
        <Button type="submit" size="sm" disabled={busy}>
          生成并下载 JSON
        </Button>
      </form>
    </details>
  );
}
