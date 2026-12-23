import { useState } from "react";
import type { Mode, Scenario } from "./session";

function stages(scenario: Scenario) {
  return [
    { label: "来源原件", content: scenario.original },
    { label: "索引片段", content: scenario.trace.indexed },
    { label: "召回候选", content: scenario.trace.candidates },
    { label: "重排结果", content: scenario.trace.selected },
    { label: "答案上下文", content: scenario.trace.context },
  ];
}

export function EvidenceView({
  scenario,
  mode,
}: {
  scenario: Scenario;
  mode: Mode;
}) {
  const [visible, setVisible] = useState(0);
  const items = stages(scenario);
  const renderStage = ({ label, content }: (typeof items)[number]) => (
    <li key={label}>
      <h4>{label}</h4>
      {content ? <p>{content}</p> : <p className="muted">未返回片段</p>}
    </li>
  );

  return (
    <section className="lab-panel" aria-label="排查证据">
      <h3>排查证据</h3>
      <p className="lab-caption">{scenario.title}</p>
      {mode === "baseline" && (
        <div className="lab-tabs" role="group" aria-label="切换排查工具">
          {items.map(({ label }, index) => (
            <button
              type="button"
              aria-pressed={visible === index}
              key={label}
              onClick={() => setVisible(index)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <ol
        className={
          mode === "prototype" ? "lab-evidence lab-trace" : "lab-evidence"
        }
      >
        {(mode === "prototype" ? items : [items[visible]]).map(renderStage)}
      </ol>
    </section>
  );
}
