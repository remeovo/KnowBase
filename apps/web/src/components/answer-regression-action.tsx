import { useRef, useState } from 'react';
import { answerFeedbackApi } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { RequestFailure } from './request-failure';
import { Button } from './ui/button';

export function AnswerRegressionAction({
  question,
  receipt,
}: {
  question: string;
  receipt: string;
}) {
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const submitting = useRef(false);

  async function add() {
    if (submitting.current || added) return;
    submitting.current = true;
    setSaving(true);
    setFailure(undefined);
    try {
      await answerFeedbackApi.addRegressionCase({ receipt, question });
      setAdded(true);
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return added ? (
    <span role="status" className="text-xs text-muted-foreground">
      已加入回归用例
    </span>
  ) : (
    <div className="space-y-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={saving}
        title="将原问题和引用位置提交给管理员"
        onClick={() => void add()}
      >
        {saving ? '正在添加…' : '加入回归用例'}
      </Button>
      {failure && (
        <RequestFailure title="无法加入回归用例" failure={failure} />
      )}
    </div>
  );
}
