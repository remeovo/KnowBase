import { useState, type FormEvent } from "react";
import { compareCase, verifyCase, type FailureCase } from "./case-tracker";
import { parseRepairReport, type RepairReport } from "./repair-report";

export function CaseRecheck({
  item,
  onSave,
}: {
  item: FailureCase;
  onSave: (value: FailureCase) => void;
}) {
  const [report, setReport] = useState<RepairReport>();
  const [caseId, setCaseId] = useState("");
  const [error, setError] = useState("");
  const comparison = report && compareCase(item, report, caseId);

  function close(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!report) return;
    try {
      onSave(
        verifyCase(item, report, caseId, new FormData(event.currentTarget)),
      );
    } catch (error) {
      setError((error as Error).message);
    }
  }

  return (
    <form className="lab-panel lab-form" aria-label="录入复验" onSubmit={close}>
      <h3>按原问题复验</h3>
      <p className="lab-caption">
        导入隔离运行报告，核对预期原句是否回到候选、回答上下文和引用。
      </p>
      <label>
        复验报告
        <input
          type="file"
          accept="application/json,.json"
          onChange={async (event) => {
            const file = event.currentTarget.files?.[0];
            if (!file) return;
            const input = event.currentTarget;
            input.disabled = true;
            setError("");
            setReport(undefined);
            setCaseId("");
            try {
              if (file.size > 1024 * 1024) throw new Error();
              const next = parseRepairReport(await file.text());
              const match = next.results.find(({ caseId }) =>
                compareCase(item, next, caseId),
              );
              if (!match) {
                setError("报告中没有与案例问题一致的复验结果。");
                return;
              }
              setReport(next);
              setCaseId(match.caseId);
            } catch {
              setError("请选择不超过 1 MiB 的完整隔离复验报告。");
            } finally {
              input.disabled = false;
              input.value = "";
            }
          }}
        />
      </label>
      {comparison && (
        <>
          <dl className="lab-checks">
            <dt>预期原句在候选里</dt>
            <dd>
              {comparison.beforeCandidates ? "有" : "无"} →{" "}
              {comparison.afterCandidates ? "有" : "无"}
            </dd>
            <dt>预期原句在回答上下文里</dt>
            <dd>
              {comparison.beforeContext ? "有" : "无"} →{" "}
              {comparison.afterContext ? "有" : "无"}
            </dd>
            <dt>修复后的引用包含预期原句</dt>
            <dd>{comparison.afterSource ? "有" : "无"}</dd>
          </dl>
          <details>
            <summary>查看两次回答</summary>
            <blockquote className="lab-prewrap">
              {comparison.beforeAnswer}
            </blockquote>
            <blockquote className="lab-prewrap">
              {comparison.afterAnswer}
            </blockquote>
          </details>
          <label className="lab-inline">
            <input type="checkbox" name="reviewed" required />{" "}
            我已核对修复后的回答
          </label>
          <label>
            复验结论
            <textarea name="note" required maxLength={2000} />
          </label>
          <button
            className="lab-primary"
            type="submit"
            disabled={!comparison.afterContext || !comparison.afterSource}
          >
            标记已复验
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
