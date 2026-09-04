import type { ReactNode } from "react";
import type { ExamAnnotation } from "../../types";
export function renderAnnotatedText(content: string, annotations: ExamAnnotation[], baseOffset = 0): ReactNode[] {
  const relevant = annotations
    .filter((annotation) => annotation.end_offset > baseOffset && annotation.start_offset < baseOffset + content.length)
    .sort((left, right) => left.start_offset - right.start_offset || left.end_offset - right.end_offset);
  if (relevant.length === 0) return [content];

  const pieces: ReactNode[] = [];
  let cursor = 0;
  relevant.forEach((annotation) => {
    const start = Math.max(cursor, annotation.start_offset - baseOffset, 0);
    const end = Math.min(content.length, annotation.end_offset - baseOffset);
    if (end <= start) return;
    if (start > cursor) pieces.push(content.slice(cursor, start));
    pieces.push(
      <mark key={`${annotation.id}-${baseOffset}-${start}`} title={annotation.selected_text} className={`exam-annotation-fallback exam-highlight-${annotation.color}`}>
        {content.slice(start, end)}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < content.length) pieces.push(content.slice(cursor));
  return pieces;
}
