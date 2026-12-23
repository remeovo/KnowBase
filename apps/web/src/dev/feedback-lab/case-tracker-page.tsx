import { useState, type FormEvent } from "react";
import { CaseRecheck } from "./case-recheck";
import { readCases, saveCase } from "./case-storage";
import {
  caseStatus,
  createFailureCase,
  diagnose,
  symptoms,
  type FailureCase,
} from "./case-tracker";
import { causes } from "./session";

function loadCases() {
  try {
    return { items: readCases(localStorage), error: "" };
  } catch {
    return { items: [], error: "无法读取本地错例。原记录已保留。" };
  }
}

function download(items: FailureCase[]) {
  const file = new Blob(
    [JSON.stringify({ schema: "knowbase-feedback-cases-v1", items }, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "knowbase-feedback-cases.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CaseTrackerPage() {
  const [state, setState] = useState(loadCases);
  const [selectedId, select] = useState("");
  const [filter, setFilter] = useState("");
  const selected = state.items.find((item) => item.id === selectedId);
  const filtered = state.items.filter(
    (item) => !filter || caseStatus(item) === filter,
  );

  function save(next: () => FailureCase, previous?: FailureCase) {
    try {
      const item = next();
      setState({ items: saveCase(localStorage, item, previous), error: "" });
      if (filter && caseStatus(item) !== filter) setFilter("");
      select(item.id);
      return true;
    } catch (error) {
      setState((value) => ({
        ...value,
        error: error instanceof Error ? error.message : "本地保存失败。",
      }));
      return false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, previous?: FailureCase) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    if (
      save(
        () => (previous ? diagnose(previous, input) : createFailureCase(input)),
        previous,
      ) &&
      !previous
    )
      form.reset();
  }

  return (
    <main className="lab-shell">
      <header className="lab-header">
        <span>KnowBase</span>
        <a href="./feedback-lab.html">返回计时实验</a>
      </header>
      <h1>错例收集</h1>
      <p className="lab-caption">
        请填入脱敏内容。案例保存在当前浏览器，供本地归因和复验。
      </p>
      <div className="lab-grid lab-repair-results">
        <form
          className="lab-panel lab-form"
          aria-label="新增错例"
          onSubmit={(event) => submit(event)}
        >
          <h2>新增错例</h2>
          <label>
            原问题
            <textarea name="question" required maxLength={1000} />
          </label>
          <label>
            反馈类型
            <select name="symptom">
              {symptoms.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            错误回答或现象
            <textarea name="observed" required maxLength={3000} />
          </label>
          <label>
            预期原句（可稍后补充）
            <textarea name="expectedQuote" maxLength={2000} />
          </label>
          <label>
            问答请求 ID（可选）
            <input name="requestId" maxLength={128} />
          </label>
          <button type="submit" className="lab-primary">
            保存错例
          </button>
        </form>
        <section className="lab-panel lab-form" aria-label="错例列表">
          <h2>错例列表</h2>
          <label>
            按状态筛选
            <select
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                select("");
              }}
            >
              <option value="">全部状态</option>
              {["待归因", "待复验", "已复验"].map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
          </label>
          <button
            className="lab-export"
            type="button"
            disabled={!state.items.length}
            onClick={() => download(state.items)}
          >
            导出错例 JSON
          </button>
          {filtered.length ? (
            <ul className="lab-case-list">
              {filtered.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-pressed={selectedId === item.id}
                    onClick={() => select(item.id)}
                  >
                    <strong>{item.question}</strong>
                    <span>
                      {item.symptom} · {caseStatus(item)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lab-caption">当前没有匹配的错例。</p>
          )}
        </section>
      </div>
      {state.error && (
        <p className="lab-panel lab-repair-results" role="alert">
          {state.error}
        </p>
      )}
      {selected && (
        <section
          key={selected.id}
          className="lab-repair-results"
          aria-label="案例详情"
        >
          <div className="lab-ticket">
            <p className="lab-ticket-meta">
              {selected.symptom} · {caseStatus(selected)}
            </p>
            <h2>{selected.question}</h2>
            <p className="lab-prewrap">{selected.observed}</p>
            {selected.requestId && <p>请求 ID {selected.requestId}</p>}
          </div>
          {selected.verification ? (
            <div className="lab-panel lab-form">
              <h3>复验已记录</h3>
              {selected.diagnosis && (
                <p>
                  归因 · {causes[selected.diagnosis.cause]}　修复 ·{" "}
                  {selected.diagnosis.change}
                </p>
              )}
              <p>预期原句 · {selected.expectedQuote}</p>
              <p>
                {selected.verification.backend} ·{" "}
                {selected.verification.reportCaseId}
              </p>
              <p>{selected.verification.note}</p>
            </div>
          ) : (
            <div className="lab-grid">
              <form
                className="lab-panel lab-form"
                aria-label="归因与定向修复"
                onSubmit={(event) => submit(event, selected)}
              >
                <h3>归因与定向修复</h3>
                <label>
                  归因
                  <select
                    name="cause"
                    defaultValue={selected.diagnosis?.cause ?? "unknown"}
                  >
                    {Object.entries(causes).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  归因证据
                  <textarea
                    name="evidence"
                    required
                    maxLength={2000}
                    defaultValue={selected.diagnosis?.evidence}
                  />
                </label>
                <label>
                  单项修复
                  <textarea
                    name="change"
                    required
                    maxLength={2000}
                    defaultValue={selected.diagnosis?.change}
                  />
                </label>
                <label>
                  用于复验的原句
                  <textarea
                    name="expectedQuote"
                    required
                    maxLength={2000}
                    defaultValue={selected.expectedQuote}
                  />
                </label>
                <button type="submit" className="lab-primary">
                  保存归因
                </button>
              </form>
              {selected.diagnosis && (
                <CaseRecheck
                  key={selected.expectedQuote}
                  item={selected}
                  onSave={(item) => save(() => item, selected)}
                />
              )}
            </div>
          )}
        </section>
      )}
    </main>
  );
}
