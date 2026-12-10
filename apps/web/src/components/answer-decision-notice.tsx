import { Link } from 'react-router-dom';
import type { AnswerResult } from '@/lib/api';
import { sourceHref } from '@/lib/source-href';
const labels: Record<AnswerResult['status'], string> = {
  answered: '已回答',
  partial: '部分回答',
  clarification: '需要补充条件',
  updating: '资料尚未就绪',
  insufficient: '信息不足',
  conflict: '来源冲突',
};
export function AnswerDecisionNotice({
  result,
  onClarify,
}: {
  result: AnswerResult;
  onClarify?: () => void;
}) {
  return (
    <div className="mt-2 space-y-2 text-[12px] text-muted-foreground">
      <span className="rounded border border-border px-2 py-0.5">
        {labels[result.status]}
      </span>
      {!!result.decision?.missing.length && (
        <p>暂缺：{result.decision.missing.join('；')}</p>
      )}
      {result.status === 'clarification' && onClarify && (
        <button
          type="button"
          className="block text-primary hover:underline"
          onClick={onClarify}
        >
          补充原问题
        </button>
      )}
      {result.status === 'partial' && !!result.conflicts?.length && (
        <p>
          来源冲突：
          {[...new Set(result.conflicts.map((item) => item.requirement))].join(
            '；',
          )}
        </p>
      )}
      {result.conflicts?.map((x, i) => (
        <blockquote
          className="border-l-2 border-border pl-3"
          key={`${x.sourceId}-${i}`}
        >
          <Link
            className="text-primary hover:underline"
            to={sourceHref(
              x.documentId,
              x.sourceReference?.version,
              x.sourceReference,
            )}
          >
            {x.title}
          </Link>
          <p>{x.quote}</p>
        </blockquote>
      ))}
    </div>
  );
}
