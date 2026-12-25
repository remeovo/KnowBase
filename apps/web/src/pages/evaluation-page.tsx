import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { EvaluationFilePanel } from '@/components/evaluation-file-panel';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-header';
import { RequestFailure } from '@/components/request-failure';
import {
  evaluationApi,
  type AuthUser,
  type EvaluationFileSummary,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

export function EvaluationPage() {
  const user = useOutletContext<AuthUser | null>();
  return (
    <EvaluationWorkspace
      key={`${user?.id}:${user?.superAdmin}:${user?.evaluationMaintainer}`}
      canGrant={
        user?.workspace?.kind === 'ORGANIZATION'
          ? user.role === 'ADMIN'
          : user?.superAdmin === true && !user.workspace
      }
    />
  );
}

function EvaluationWorkspace({ canGrant }: { canGrant: boolean }) {
  const [files, setFiles] = useState<EvaluationFileSummary[]>();
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void evaluationApi.files(controller.signal).then(
      (items) => {
        if (!controller.signal.aborted) setFiles(items);
      },
      (error) => {
        if (!controller.signal.aborted) setFailure(requestFailure(error));
      },
    );
    return () => controller.abort();
  }, [attempt]);

  if (failure)
    return (
      <RequestFailure
        title="无法打开此页面"
        failure={failure}
        onRetry={() => {
          setFailure(undefined);
          setAttempt((value) => value + 1);
        }}
      />
    );
  if (!files)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在加载…
      </p>
    );

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="评测管理"
        title="评测用例"
        description="浏览离线回归文件，在草稿中维护合成测试用例。"
        actions={
          canGrant && (
            <Button asChild size="sm" variant="outline">
              <Link to="/organization">管理评测授权</Link>
            </Button>
          )
        }
      />
      {files.map((file) => (
        <EvaluationFilePanel key={file.name} summary={file} />
      ))}
    </div>
  );
}
