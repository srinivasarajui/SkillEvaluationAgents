import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The small Markdown subset the assistants write: paragraphs, "- " lists, pipe tables, **bold**,
 * `code` and [links](/admin/...). Rendered as React elements, never HTML; only links to paths inside
 * this app are kept (anything else stays plain text).
 */
export function ChatMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return <div className={cn("grid gap-2 leading-relaxed", className)}>{blocks.map((b, i) => block(b, `b${i}`))}</div>;
}

function block(src: string, key: string): ReactNode {
  const lines = src.split("\n");
  if (lines.every((l) => l.trim().startsWith("|"))) return table(lines, key);
  if (lines.every((l) => /^\s*[-*] /.test(l))) {
    return (
      <ul key={key} className="grid list-disc gap-0.5 pl-5">
        {lines.map((l, i) => (
          <li key={i}>{inline(l.replace(/^\s*[-*] /, ""), `${key}-${i}`)}</li>
        ))}
      </ul>
    );
  }
  return (
    <p key={key}>
      {lines.map((l, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {inline(l, `${key}-${i}`)}
        </Fragment>
      ))}
    </p>
  );
}

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function table(lines: string[], key: string): ReactNode {
  const rows = lines.filter((l) => !/^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(l)).map(cells);
  const [head, ...body] = rows;
  return (
    <div key={key} className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {head!.map((c, i) => (
              <th key={i} scope="col" className="border-b px-2 py-1 text-left font-medium">
                {inline(c, `${key}-h${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border-b border-border/60 px-2 py-1 tabular-nums">
                  {inline(c, `${key}-${i}-${j}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Internal app paths only: "/admin/..." but not "//host" or "javascript:". */
export const isInternalPath = (href: string) => /^\/(?!\/)[\w\-/.?=&%#]*$/.test(href);

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(<Fragment key={`${key}-t${n++}`}>{text.slice(last, m.index)}</Fragment>);
    const tok = m[0];
    if (tok.startsWith("**")) out.push(<strong key={`${key}-s${n++}`}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={`${key}-c${n++}`}>{tok.slice(1, -1)}</code>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)!;
      out.push(
        isInternalPath(href!) ? (
          <Link key={`${key}-l${n++}`} to={href as never} className="font-medium underline underline-offset-4">
            {label}
          </Link>
        ) : (
          <Fragment key={`${key}-l${n++}`}>{label}</Fragment>
        ),
      );
    }
    last = m.index! + tok.length;
  }
  if (last < text.length) out.push(<Fragment key={`${key}-t${n++}`}>{text.slice(last)}</Fragment>);
  return out;
}
