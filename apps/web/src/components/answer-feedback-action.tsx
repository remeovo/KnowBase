import { useRef, useState, type FormEvent } from 'react';
import {
  answerFeedbackApi,
  type AnswerCitation,
  type AnswerResult,
  type FeedbackCategory,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog';
import { Textarea } from './ui/textarea';
import { RequestFailure } from './request-failure';

export function AnswerFeedbackAction({
  result,
  citation,
}: {
  result: AnswerResult;
  citation?: AnswerCitation;
}) {
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const [category, setCategory] = useState<FeedbackCategory>(
    citation ? 'citation_wrong' : 'answer_wrong',
  );
  const [error, setError] = useState<RequestFailureInfo>();
  const submitting = useRef(false);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!result.feedbackReceipt || !note.trim() || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await answerFeedbackApi.create({
        receipt: result.feedbackReceipt,
        question: result.question,
        category,
        sourceId: citation?.sourceId,
        note: note.trim(),
      });
      setSubmitted(true);
      setOpen(false);
    } catch (error) {
      setError(requestFailure(error));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  if (submitted)
    return (
      <span role="status" className="text-xs text-muted-foreground">
        {citation ? `[${citation.sourceId}] 已反馈` : '已提交反馈'}
      </span>
    );
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!submitting.current) setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          aria-label={
            citation ? `反馈引用 ${citation.sourceId} 不符` : undefined
          }
        >
          {citation ? '引用不符' : '反馈答案问题'}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {citation ? `反馈引用 ${citation.sourceId}` : '反馈答案问题'}
          </DialogTitle>
          <DialogDescription>
            管理员将收到原问题、引用位置和你填写的说明。
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => void send(event)}>
          {!citation && (
            <label className="block text-sm">
              问题类型
              <select
                value={category}
                onChange={(event) =>
                  setCategory(event.target.value as FeedbackCategory)
                }
                className="mt-1 block rounded-md border border-input bg-background px-2 py-1"
              >
                <option value="answer_wrong">答案有误</option>
                <option value="missing_material">缺少资料</option>
              </select>
            </label>
          )}
          <label className="block text-sm">
            问题说明
            <Textarea
              className="mt-1"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              required
              maxLength={2000}
              placeholder="说明哪里有误，或指出应该查哪份资料"
            />
          </label>
          {error && <RequestFailure title="暂时无法提交反馈" failure={error} />}
          <DialogFooter>
            <Button type="submit" disabled={saving || !note.trim()}>
              {saving ? '正在提交…' : '提交反馈'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
