import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { InflectionReview } from "../../../src/components/InflectionReview";
import { createWordCardPreview } from "../../../src/components/WordCardModal";
import type { Item } from "../../../src/types";

function InflectionReviewFixture() {
  const [item, setItem] = useState<Item>({
    ...createWordCardPreview({ text: "consequence", meaning_zh: "结果；后果" }),
    id: "consequence-fixture",
  });
  return <>
    <button onClick={() => setItem(current => ({ ...current, inflection_checked: true }))}>载入已确认词形</button>
    <button onClick={() => setItem(current => ({
      ...current,
      inflection_checked: true,
      inflection_review: { id: "review-fixture", form: current.text, sentence: "", candidates: [], reason: "" },
    }))}>载入待确认词形</button>
    <InflectionReview item={item} onChange={setItem} />
  </>;
}

createRoot(document.getElementById("inflection-review-fixture")!).render(<StrictMode><InflectionReviewFixture /></StrictMode>);
