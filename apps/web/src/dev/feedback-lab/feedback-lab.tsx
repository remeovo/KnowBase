import { useState } from "react";
import { FeedbackReview } from "./feedback-review";
import {
  assignedCases,
  reviewExport,
  type Assignment,
  type Review,
} from "./session";

const assignments = {
  practice: "练习 · 4 道题",
  "reviewer-a": "验收 · 维护者 A",
  "reviewer-b": "验收 · 维护者 B",
};

function download(
  assignment: Assignment,
  startedAt: string,
  reviews: Review[],
) {
  const json = JSON.stringify(
    reviewExport(assignment, startedAt, reviews),
    null,
    2,
  );
  const url = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `knowbase-feedback-${assignment}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FeedbackLab() {
  const [selection, setSelection] = useState<Assignment>("practice");
  const [session, setSession] = useState<{
    assignment: Assignment;
    startedAt: string;
  }>();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [opened, setOpened] = useState(false);
  const items = session ? assignedCases(session.assignment) : [];
  const next = items[reviews.length];

  return (
    <main className="lab-shell">
      <header className="lab-header">
        <span>KnowBase</span>
        {!session && (
          <nav className="lab-nav">
            <a href="?view=cases">错例收集</a>
            <a href="?view=repair">查看隔离复验报告</a>
          </nav>
        )}
      </header>
      <h1>问答纠错实验</h1>
      {!session ? (
        <form
          className="lab-panel lab-form lab-start"
          onSubmit={(event) => {
            event.preventDefault();
            setSession({
              assignment: selection,
              startedAt: new Date().toISOString(),
            });
          }}
        >
          <p>
            阅读用户报告，核对各阶段证据，记录问题原因和复查方法。每题打开后开始计时。
          </p>
          <label>
            选择实验分组
            <select
              value={selection}
              onChange={(event) =>
                setSelection(event.target.value as Assignment)
              }
            >
              {Object.entries(assignments).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className="lab-primary" type="submit">
            进入实验
          </button>
        </form>
      ) : (
        <div className="lab-progress">
          <span>
            {assignments[session.assignment]} · 已记录 {reviews.length}/
            {items.length}
          </span>
          <button
            type="button"
            disabled={!reviews.length}
            onClick={() =>
              download(session.assignment, session.startedAt, reviews)
            }
          >
            下载记录
          </button>
        </div>
      )}
      {session &&
        next &&
        (opened ? (
          <FeedbackReview
            key={next.scenario.id}
            scenario={next.scenario}
            mode={next.mode}
            onSave={(review) => {
              setReviews((previous) => [...previous, review]);
              setOpened(false);
            }}
          />
        ) : (
          <section className="lab-panel lab-start">
            <h2>第 {reviews.length + 1} 题</h2>
            <button
              className="lab-primary"
              type="button"
              onClick={() => setOpened(true)}
            >
              打开用户报告并计时
            </button>
          </section>
        ))}
      {session && !next && <p role="status">本组已完成，请下载记录。</p>}
    </main>
  );
}
