import { useRef, useState, type FormEvent } from "react";
import { EvidenceView } from "./evidence-view";
import {
  causes,
  type Cause,
  type Mode,
  type Review,
  type Scenario,
} from "./session";

export function FeedbackReview({
  scenario,
  mode,
  onSave,
}: {
  scenario: Scenario;
  mode: Mode;
  onSave: (review: Review) => void;
}) {
  const [started] = useState(() => performance.now());
  const submitted = useRef(false);
  const [diagnosis, setDiagnosis] = useState<Review | null>(null);
  const repair = scenario.repair;

  function recordDiagnosis(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const cause = String(form.get("cause")) as Cause;
    const evidence = String(form.get("evidence")).trim();
    const action = String(form.get("action")).trim();
    if (
      submitted.current ||
      !Object.hasOwn(causes, cause) ||
      !evidence ||
      !action
    )
      return;
    const review: Review = {
      caseId: scenario.id,
      mode,
      elapsedMs: Math.round(performance.now() - started),
      cause,
      evidence,
      action,
    };
    submitted.current = true;
    if (repair) setDiagnosis(review);
    else onSave(review);
  }

  function recordRepair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const outcome = form.get("outcome");
    const note = String(form.get("note")).trim();
    if (
      diagnosis &&
      note &&
      (outcome === "verified" || outcome === "unresolved")
    )
      onSave({ ...diagnosis, repairCheck: { outcome, note } });
  }

  return (
    <>
      <section className="lab-ticket" aria-label="用户报告">
        <div className="lab-ticket-meta">
          <span>
            {scenario.id} · {mode === "baseline" ? "对照模式" : "纠错原型"}
          </span>
          <span className="lab-reason">{scenario.feedback}</span>
        </div>
        <h2>{scenario.question}</h2>
        <p>{scenario.answer}</p>
      </section>
      <div className="lab-grid">
        <EvidenceView scenario={scenario} mode={mode} />
        {diagnosis && repair ? (
          <form
            className="lab-panel lab-form"
            onSubmit={recordRepair}
            aria-label="复查修复"
          >
            <h3>复查同一个问题</h3>
            <p className="lab-caption">模拟修复后的回放，诊断用时已记录。</p>
            <p>{repair.answer}</p>
            <blockquote>{repair.quote}</blockquote>
            <label>
              复查结果
              <select name="outcome" defaultValue="" required>
                <option value="" disabled>
                  选择结果
                </option>
                <option value="verified">证据足以确认修复</option>
                <option value="unresolved">仍无法确认</option>
              </select>
            </label>
            <label>
              判定依据
              <textarea name="note" required maxLength={1200} autoFocus />
            </label>
            <button className="lab-primary" type="submit">
              记录复查并继续
            </button>
          </form>
        ) : (
          <form
            className="lab-panel lab-form"
            onSubmit={recordDiagnosis}
            aria-label="记录诊断"
          >
            <h3>记录诊断</h3>
            <label>
              问题原因
              <select name="cause" defaultValue="" required>
                <option value="" disabled>
                  选择原因
                </option>
                {Object.entries(causes).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              判断依据
              <textarea name="evidence" required maxLength={1200} />
            </label>
            <label>
              修复后怎么验证
              <textarea name="action" required maxLength={1200} />
            </label>
            <button className="lab-primary" type="submit">
              {repair ? "记录诊断并查看复查" : "记录诊断并继续"}
            </button>
          </form>
        )}
      </div>
    </>
  );
}
