import { useRef, useState, type ChangeEvent } from "react";
import {
  parseRepairReport,
  type RepairEvidence,
  type RepairReport,
} from "./repair-report";

function Excerpts({ entries }: { entries: string[] }) {
  if (!entries.length) return <p className="muted">未返回片段</p>;
  return (
    <ul className="lab-excerpts">
      {entries.map((content, index) => (
        <li key={index}>{content}</li>
      ))}
    </ul>
  );
}

function Snapshot({
  label,
  evidence,
}: {
  label: string;
  evidence: RepairEvidence;
}) {
  return (
    <section className="lab-panel" aria-label={label}>
      <h3>{label}</h3>
      <ol className="lab-evidence lab-trace">
        <li>
          <h4>引用片段 · 文档版本 {evidence.sourceVersion}</h4>
          <p className="lab-prewrap">{evidence.sourceExcerpt}</p>
        </li>
        {evidence.recallRoutes.map(({ route, candidates }) => (
          <li key={route}>
            <details>
              <summary>
                {route === "keyword" ? "关键词" : "语义"}召回 ·{" "}
                {candidates.length} 个片段
              </summary>
              <Excerpts entries={candidates} />
            </details>
          </li>
        ))}
        <li>
          <details open>
            <summary>回答使用的证据 · {evidence.context.length} 个片段</summary>
            <Excerpts entries={evidence.context} />
          </details>
        </li>
        <li>
          <h4>固定模型回答</h4>
          <p className="lab-prewrap">{evidence.answer}</p>
        </li>
      </ol>
    </section>
  );
}

export function RepairReview() {
  const [loaded, setLoaded] = useState<{
    report: RepairReport;
    filename: string;
  }>();
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState("");
  const request = useRef(0);
  const report = loaded?.report;
  const scenario = report?.results[selected];

  async function openReport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = "";
    const current = ++request.current;
    setLoaded(undefined);
    setError("");
    try {
      if (file.size > 1024 * 1024) throw new Error("Report exceeds 1 MiB");
      const next = parseRepairReport(await file.text());
      if (current !== request.current) return;
      setSelected(0);
      setLoaded({ report: next, filename: file.name });
    } catch {
      if (current === request.current)
        setError(
          "无法打开报告。请选择隔离复验完成后生成的 report.json，文件不超过 1 MiB。",
        );
    }
  }

  return (
    <main className="lab-shell">
      <header className="lab-header">
        <span>KnowBase</span>
        <a href="./feedback-lab.html">返回计时实验</a>
      </header>
      <h1>隔离复验报告</h1>
      <section className="lab-panel lab-form" aria-label="导入复验报告">
        <p>报告在本机浏览器读取。样本为合成资料，回答由固定模型替身生成。</p>
        <label>
          打开实验报告{" "}
          <input
            type="file"
            accept="application/json,.json"
            onChange={openReport}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {loaded && (
          <p role="status" className="lab-caption">
            已读取 {loaded.filename}
          </p>
        )}
        {report && (
          <label>
            选择复验问题
            <select
              value={selected}
              onChange={(event) => setSelected(Number(event.target.value))}
            >
              {report.results.map(({ caseId, originalQuestion }, index) => (
                <option key={caseId} value={index}>
                  {caseId} · {originalQuestion}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      {report && scenario && (
        <div className="lab-repair-results">
          <section className="lab-ticket">
            <p className="lab-ticket-meta">
              {scenario.caseId} · {report.semanticBackend} · Top {scenario.topK}
            </p>
            <h2>{scenario.originalQuestion}</h2>
          </section>
          <div className="lab-grid lab-compare" key={scenario.caseId}>
            <Snapshot label="修复前" evidence={scenario.before} />
            <Snapshot label="修复后" evidence={scenario.after} />
          </div>
        </div>
      )}
    </main>
  );
}
