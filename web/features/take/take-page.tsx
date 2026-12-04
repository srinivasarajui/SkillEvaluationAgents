import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { COMPANY_NAME, PRODUCT_NAME } from "@/components/brand";
import { Markdown } from "@/components/markdown";
import { MugguStrip } from "@/components/muggu";
import { usePageTitle } from "@/components/page";
import { ReportDelayed, ReportView, type ReportData } from "@/components/report-view";
import { ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { ProctoringGate } from "@/features/proctoring/intro";
import { TakerProctoringSummary, useTakeProctoring } from "@/features/proctoring/take";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import { type PendingReport, reportDelayed, reportRefetchInterval } from "@/lib/report-status";
import { AnswerInput } from "./answer-input";
import { END_TEST_COPY, finishedCopy } from "./finish";
import { useHeartbeat } from "./heartbeat";
import { Timer } from "./timer";
import { type Answer, answerPayload, initialAnswer, isEmptyAnswer, type TakeInfo, type TakeState } from "./types";

const s = api.session[":token"];

/** The whole test-taker flow for one private link: intro, questions, finish, report. */
export function TakePage({ token }: { token: string }) {
  const info = useQuery({
    queryKey: ["take", token],
    queryFn: () => unwrap(s.$get({ param: { token } })),
    enabled: !!token,
  });
  usePageTitle(info.data?.test.title ?? "Your assessment");

  if (!token) {
    return (
      <TakeShell>
        <Message title="This link is incomplete">Open the full link from your invitation email.</Message>
      </TakeShell>
    );
  }
  if (info.isPending) {
    return (
      <TakeShell>
        <h1 className="sr-only">Opening your assessment</h1>
        <LoadingState label="Opening your assessment" />
      </TakeShell>
    );
  }
  if (info.isError) {
    const e = info.error;
    const known = e instanceof ApiError && (e.status === 404 || e.status === 410);
    return (
      <TakeShell>
        {known ? (
          <Message title="This link can't be used">
            {e.status === 404 ? "We couldn't find this invitation. Check that you opened the full link from your email." : e.message}
          </Message>
        ) : (
          <>
            <h1 className="mb-4 text-2xl font-semibold">We couldn't open your assessment</h1>
            <ErrorState error={e} onRetry={() => info.refetch()} />
          </>
        )}
      </TakeShell>
    );
  }

  const data = info.data;
  if (data.status === "revoked" || data.status === "expired") {
    return (
      <TakeShell title={data.test.title}>
        <Message title={data.status === "revoked" ? "This invitation has been withdrawn" : "This invitation has expired"}>
          If you think this is a mistake, contact the person who invited you.
        </Message>
      </TakeShell>
    );
  }
  if (data.status === "invited") return <Intro token={token} info={data} />;
  if (data.status === "in_progress") return <Runner token={token} info={data} />;
  return <Finished token={token} info={data} />;
}

function TakeShell({
  title, progress, strip, aside, timer, children,
}: { title?: string; progress?: string; strip?: React.ReactNode; aside?: React.ReactNode; timer?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="chrome sticky top-0 z-10 shadow-pop">
        <div className="take-head mx-auto max-w-[45rem] px-4 pt-3 pb-2.5 sm:px-6">
          <div className="min-w-0 [grid-area:brand]">
            <p className="truncate text-sm leading-tight">
              <span className="font-brand font-semibold whitespace-nowrap">{PRODUCT_NAME}</span> <span className="text-muted-foreground">by {COMPANY_NAME}</span>
            </p>
            {title && <p className="truncate text-xs text-muted-foreground">{title}</p>}
          </div>
          {aside && <div className="flex justify-end [grid-area:aside]">{aside}</div>}
          {timer && <div className="flex justify-end [grid-area:timer]">{timer}</div>}
          {strip && <div className="min-w-0 self-center [grid-area:strip]">{strip}</div>}
          {progress && <p className="hidden self-center text-right text-xs text-muted-foreground tabular-nums [grid-area:progress] sm:block">{progress}</p>}
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[45rem] flex-1 px-4 py-8 outline-none sm:px-6">
        {children}
      </main>
    </div>
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-3">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground">{children}</p>
    </div>
  );
}

// ---- Intro --------------------------------------------------------------------------------------------
function Intro({ token, info }: { token: string; info: TakeInfo }) {
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: () => unwrap(s.start.$post({ param: { token } })),
    onSuccess: (state) => {
      queryClient.setQueryData(["take", token, "current"], { ...state, syncedAt: Date.now() });
      void queryClient.invalidateQueries({ queryKey: ["take", token], exact: true });
    },
  });
  const t = info.test;
  const types = t.question_types.map((x) => TYPE_LABELS[x] ?? x).join(", ");
  return (
    <TakeShell title={t.title}>
      <div className="grid gap-8 [&>*]:min-w-0">
        <div className="grid gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Hello {info.person_name}</h1>
          <p className="text-muted-foreground">Welcome to {t.title}. Here's what to expect before you begin.</p>
        </div>
        {t.description && <Markdown text={t.description} />}
        <section aria-labelledby="covers" className="grid gap-2">
          <h2 id="covers" className="text-lg font-semibold">
            What this assessment covers
          </h2>
          <ul className="ml-5 grid list-disc gap-1">
            {t.topics.map((topic) => (
              <li key={topic.name}>
                <span className="font-medium">{topic.name}</span>
                {topic.subtopics.length > 0 && <span className="text-muted-foreground">: {topic.subtopics.join(", ")}</span>}
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="how" className="grid gap-2">
          <h2 id="how" className="text-lg font-semibold">
            How it works
          </h2>
          <ul className="ml-5 grid list-disc gap-1.5">
            <li>
              You have <strong>{t.duration_minutes} minutes</strong>. The clock starts when you press Start and keeps running if you close the page; you can come back with the same link.
            </li>
            <li>Questions come one at a time and adapt to your answers to find your level. You can't go back to a question.</li>
            <li>
              Question types: {types}.{t.followups ? " After a written or coding answer you may get a short follow-up about your reasoning." : ""}
            </li>
            <li>It's fine not to know everything. Answer as well as you can, and explain your reasoning where asked.</li>
          </ul>
        </section>
        {start.isError && (
          <Alert variant="destructive">
            <AlertTitle>We couldn't start the assessment</AlertTitle>
            <AlertDescription>{errorMessage(start.error)}</AlertDescription>
          </Alert>
        )}
        <ProctoringGate token={token} starting={start.isPending} onStart={() => start.mutate()} />
      </div>
    </TakeShell>
  );
}

// ---- Questions ----------------------------------------------------------------------------------------
type Synced = TakeState & { syncedAt: number };

function Runner({ token, info }: { token: string; info: TakeInfo }) {
  const queryClient = useQueryClient();
  const key = ["take", token, "current"];
  const current = useQuery({
    queryKey: key,
    queryFn: async (): Promise<Synced> => ({ ...(await unwrap(s.current.$get({ param: { token } }))), syncedAt: Date.now() }),
    staleTime: Infinity,
  });
  const state = current.data;
  const item = state?.item ?? null;
  const [answer, setAnswer] = useState<Answer>({});
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownId = useRef<string | null>(null);

  const proctoring = useTakeProctoring(token, item?.id ?? null);
  useHeartbeat(token, !!item);

  const ended = useCallback(() => queryClient.invalidateQueries({ queryKey: ["take", token], exact: true }), [queryClient, token]);

  // A new question: reset the answer, move focus to the question for screen readers and keyboard users.
  useEffect(() => {
    if (!item || shownId.current === item.id) return;
    const first = shownId.current === null;
    shownId.current = item.id;
    setAnswer(initialAnswer(item));
    if (!first) {
      window.scrollTo({ top: 0 });
      headingRef.current?.focus();
    }
  }, [item]);

  useEffect(() => {
    if (state && (state.status !== "in_progress" || !state.item)) void ended();
  }, [state, ended]);

  const accept = (next: TakeState) => queryClient.setQueryData(key, { ...next, syncedAt: Date.now() });

  const submit = useMutation({
    mutationFn: () => unwrap(s.answer.$post({ param: { token }, json: answerPayload(item!, answer) })),
    onSuccess: accept,
    onError: (e) => {
      if (e instanceof ApiError && (e.status === 409 || e.status === 410)) {
        toast(e.message);
        void current.refetch();
        void ended();
      }
    },
  });
  const finish = useMutation({
    mutationFn: () => unwrap(s.finish.$post({ param: { token } })),
    onSuccess: () => void ended(),
    onError: (e) => toast(errorMessage(e)),
  });

  const onTimeUp = useCallback(() => {
    void current.refetch();
  }, [current]);

  const total = info.test.duration_minutes * 60;
  const timer =
    state && state.remaining_seconds !== null ? (
      <Timer remainingSeconds={state.remaining_seconds} syncedAt={state.syncedAt} totalSeconds={total} onTimeUp={onTimeUp} />
    ) : null;

  if (current.isPending) {
    return (
      <TakeShell title={info.test.title}>
        <h1 className="sr-only">Loading your question</h1>
        <LoadingState label="Loading your question" />
      </TakeShell>
    );
  }
  if (current.isError) {
    return (
      <TakeShell title={info.test.title}>
        <h1 className="mb-4 text-2xl font-semibold">We couldn't load your question</h1>
        <ErrorState error={current.error} onRetry={() => current.refetch()} />
      </TakeShell>
    );
  }
  if (!item) {
    return (
      <TakeShell title={info.test.title}>
        <h1 className="sr-only">Finishing your assessment</h1>
        <LoadingState label="Finishing your assessment" />
      </TakeShell>
    );
  }

  const aiGraded = item.type === "text" || item.type === "coding" || item.is_followup;
  const progress = item.is_followup ? `Question ${item.number}, follow-up` : `Question ${item.number}`;
  const busy = submit.isPending || finish.isPending;
  const doSubmit = () => (isEmptyAnswer(item, answer) ? setConfirmEmpty(true) : submit.mutate());

  return (
    <TakeShell
      title={info.test.title}
      progress={progress}
      strip={state?.progress ? <MugguStrip progress={state.progress} /> : null}
      aside={proctoring.indicator}
      timer={timer}
    >
      <form
        key={item.id}
        className="settle-in grid gap-6 [&>*]:min-w-0"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) doSubmit();
        }}
        aria-busy={busy}
      >
        <div className="grid gap-3 [&>*]:min-w-0">
          <div className="grid gap-0.5">
            <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
              {progress}
            </h1>
            <p className="text-sm text-muted-foreground">
              {item.topic}
              {item.subtopic ? ` › ${item.subtopic}` : ""} · {item.is_followup ? "Follow-up" : (TYPE_LABELS[item.type] ?? item.type)}
            </p>
          </div>
          <div id={`prompt-${item.id}`} className="min-w-0 max-w-[70ch] text-base leading-relaxed">
            <Markdown text={item.prompt} />
          </div>
        </div>
        <AnswerInput item={item} value={answer} onChange={setAnswer} disabled={busy} labelledBy={`prompt-${item.id}`} />
        {submit.isError && !(submit.error instanceof ApiError && (submit.error.status === 409 || submit.error.status === 410)) && (
          <Alert variant="destructive">
            <AlertTitle>Your answer wasn't saved</AlertTitle>
            <AlertDescription>{errorMessage(submit.error)} Your answer is still here; try again.</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t pt-4">
          <Button variant="ghost" disabled={busy} onClick={() => setConfirmFinish(true)}>
            End test
          </Button>
          <p className="min-w-0 flex-1 text-sm text-muted-foreground" role="status" aria-live="polite">
            {submit.isPending ? (aiGraded ? "Reviewing your answer. This can take a few seconds." : "Saving your answer.") : ""}
          </p>
          <Button type="submit" size="lg" disabled={busy} className="ml-auto">
            {submit.isPending ? (aiGraded ? "Reviewing your answer…" : "Saving…") : "Submit answer"}
          </Button>
        </div>
      </form>

      <AlertDialog open={confirmEmpty} onOpenChange={setConfirmEmpty}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Submit without an answer?</AlertDialogTitle>
            <AlertDialogDescription>You can't come back to this question afterwards.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep answering</AlertDialogCancel>
            <AlertDialogAction onClick={() => submit.mutate()}>Submit anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmFinish} onOpenChange={setConfirmFinish}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{END_TEST_COPY.title}</AlertDialogTitle>
            <AlertDialogDescription>{END_TEST_COPY.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{END_TEST_COPY.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => finish.mutate()}>{END_TEST_COPY.confirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TakeShell>
  );
}

// ---- Finished: report and the optional account -----------------------------------------------------------
function Finished({ token, info }: { token: string; info: TakeInfo }) {
  const copy = finishedCopy({ end_kind: info.end_kind, results_shared: info.results_shared, report_available_to_you: info.test.report_available_to_you });
  return (
    <TakeShell title={info.test.title}>
      <div className="grid gap-8 [&>*]:min-w-0">
        <div className="grid gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{copy.title}</h1>
          <p className="text-muted-foreground">{copy.body}</p>
        </div>
        {copy.showReport ? (
          <>
            <TakerReport token={token} />
            <TakerProctoringSummary token={token} />
          </>
        ) : info.end_kind === "ended_early" ? null : (
          <p>The evaluation team will share the results with you.</p>
        )}
        {!info.has_account && <AccountOffer token={token} />}
      </div>
    </TakeShell>
  );
}

function TakerReport({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const key = ["take", token, "report"];
  const report = useQuery({
    queryKey: key,
    queryFn: async () => (await unwrap(s.report.$get({ param: { token } }))) as unknown as ReportData & PendingReport,
    refetchInterval: reportRefetchInterval,
  });
  if (reportDelayed(report.data, queryClient.getQueryState(key)?.dataUpdateCount ?? 0)) return <ReportDelayed />;
  if (report.isPending || (report.data && !report.data.ready)) {
    return (
      <div className="grid gap-3">
        <p role="status" aria-live="polite" className="text-muted-foreground">
          Your report is being prepared. This usually takes under a minute.
        </p>
        <LoadingState label="Preparing your report" rows={2} />
      </div>
    );
  }
  if (report.isError) {
    if (report.error instanceof ApiError && report.error.status === 403) return <p>The evaluation team will share the results with you.</p>;
    return <ErrorState error={report.error} onRetry={() => report.refetch()} title="We couldn't load your report" />;
  }
  return (
    <div aria-live="polite">
      <ReportView data={report.data} audience="taker" />
    </div>
  );
}

function AccountOffer({ token }: { token: string }) {
  const ask = useMutation({ mutationFn: () => unwrap(s.account.$post({ param: { token } })) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Keep your results in one place</CardTitle>
        <CardDescription>Create an account to see this test and any future ones under My tests. We'll email you a link to set it up.</CardDescription>
      </CardHeader>
      <CardContent>
        {ask.isSuccess && ask.data.sent ? (
          <p role="status">
            We sent a link to <span className="font-medium">{ask.data.email_hint}</span>. It works once and expires in a few days.
          </p>
        ) : ask.isSuccess ? (
          <p role="status">We couldn't send the email right now. Ask the person who invited you to set up your account.</p>
        ) : ask.isError ? (
          <p role="alert" className="text-sm">
            {errorMessage(ask.error)}{" "}
            {ask.error instanceof ApiError && ask.error.status === 409 && /already have an account/i.test(ask.error.message) && (
              <Link to="/login" className="underline">
                Sign in
              </Link>
            )}
          </p>
        ) : null}
      </CardContent>
      {!ask.isSuccess && (
        <CardFooter>
          <Button variant="outline" disabled={ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? "Sending…" : "Email me a link"}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
