import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** `inline code` inside a line of text. */
function inline(text: string, keyBase: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={`${keyBase}-${i}`}>{part.slice(1, -1)}</code> : <Fragment key={`${keyBase}-${i}`}>{part}</Fragment>,
  );
}

function paragraph(text: string, key: string) {
  const lines = text.split("\n");
  return (
    <p key={key}>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {inline(line, `${key}-${i}`)}
        </Fragment>
      ))}
    </p>
  );
}

/**
 * The small Markdown subset used in questions and reports: ```fenced code```, `inline code`,
 * paragraphs and line breaks. Rendered as React elements (never HTML strings), so content can't inject markup.
 */
export function Markdown({ text, className, inlineOnly = false }: { text: string | null | undefined; className?: string; inlineOnly?: boolean }) {
  const src = text ?? "";
  if (inlineOnly) return <span className={cn("prose-text", className)}>{inline(src, "i")}</span>;
  const parts = src.split(/```[\w+-]*\n?/);
  return (
    <div className={cn("prose-text leading-relaxed", className)}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i}>
            <code>{part.replace(/\n$/, "")}</code>
          </pre>
        ) : (
          part
            .split(/\n{2,}/)
            .filter((p) => p.trim())
            .map((p, j) => paragraph(p.trim(), `${i}-${j}`))
        ),
      )}
    </div>
  );
}
