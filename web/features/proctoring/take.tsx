import { useQuery } from "@tanstack/react-query";
import { api, ApiError, unwrap } from "@/lib/api";
import { ProctoringIndicator } from "./indicator";
import { proctoringInfoQuery } from "./intro";
import type { ProctoringLevel } from "./labels";
import { useProctoring } from "./use-proctoring";

/** Proctoring while questions are open; returns the quiet header indicator. */
export function useTakeProctoring(token: string, itemId: string | null) {
  const info = useQuery(proctoringInfoQuery(token));
  const level = (info.data?.level ?? "off") as ProctoringLevel;
  const consent = info.data?.consent ?? null;
  const p = useProctoring({
    token,
    level,
    active: !!itemId && info.isSuccess,
    itemId,
    cameraConsented: consent?.camera === "granted",
    faceChecksOff: consent?.face_checks_off ?? false,
  });
  return { level, proctoring: p, indicator: <ProctoringIndicator level={level} p={p} /> };
}

export function ProctoringSummaryList({ data }: { data: { level: string; lines: string[]; snapshots: number } }) {
  return (
    <section aria-labelledby="recorded" className="grid gap-2">
      <h2 id="recorded" className="text-lg font-semibold">
        What proctoring recorded
      </h2>
      {data.level === "off" ? (
        <p className="text-muted-foreground">No proctoring ran during this test.</p>
      ) : data.lines.length === 0 && data.snapshots === 0 ? (
        <p className="text-muted-foreground">Nothing was recorded apart from your agreement to the notice.</p>
      ) : (
        <ul className="ml-5 grid list-disc gap-1 text-muted-foreground">
          {data.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
          {data.snapshots > 0 && <li>{data.snapshots === 1 ? "1 camera photo was taken." : `${data.snapshots} camera photos were taken.`}</li>}
        </ul>
      )}
      {data.level !== "off" && <p className="text-sm text-muted-foreground">A person reviews this. It does not change your score. If something looks wrong, tell the person who invited you.</p>}
    </section>
  );
}

/** After the test (private link): a plain summary of what was recorded, when the report is visible to the person. */
export function TakerProctoringSummary({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ["take", token, "proctoring", "summary"],
    queryFn: () => unwrap(api.proctoring.session[":token"].summary.$get({ param: { token } })),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  if (!q.data) return null;
  return <ProctoringSummaryList data={q.data} />;
}

/** The same summary on My tests → report. */
export function MyProctoringSummary({ sessionId }: { sessionId: string }) {
  const q = useQuery({
    queryKey: ["me", "report", sessionId, "proctoring"],
    queryFn: () => unwrap(api.proctoring.me.sessions[":id"].summary.$get({ param: { id: sessionId } })),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  if (!q.data) return null;
  return <ProctoringSummaryList data={q.data} />;
}
