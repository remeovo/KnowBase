import { createRoot } from "react-dom/client";
import { FeedbackLab } from "./feedback-lab";
import { RepairReview } from "./repair-review";
import { CaseTrackerPage } from "./case-tracker-page";
import "./feedback-lab.css";

if (import.meta.env.DEV) {
  const root = createRoot(document.getElementById("root")!);
  const views = new Map([
    ["repair", RepairReview],
    ["cases", CaseTrackerPage],
  ]);
  const view = new URLSearchParams(location.search).get("view");
  const Page = views.get(view ?? "") ?? FeedbackLab;
  root.render(<Page />);
  import.meta.hot?.dispose(() => root.unmount());
}
