import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Field, FieldSet } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, unwrap } from "@/lib/api";
import { QUESTION_TYPES, type QuestionType, TYPE_LABELS } from "@/lib/format";
import { testsQuery, topicsQuery } from "@/lib/queries";
import { useDebounced } from "@/lib/use-debounced";
import {
  type BuildFormValues, buildFormErrors, defaultBuildValues, LEVEL_LABELS, LEVELS, MAX_BUILD, SPREAD_LABELS, TARGET_LABELS, toBuildRequest,
} from "./model";

/**
 * Guided form for a new bank build: what to cover, which types, how many and at which levels. A live plan
 * preview shows the counts per level and type before anything is generated.
 */
export function NewBuildDialog({ initial, onClose, onStarted }: { initial?: Partial<BuildFormValues>; onClose: () => void; onStarted: (buildId: string) => void }) {
  const [v, setV] = useState<BuildFormValues>(() => defaultBuildValues(initial));
  const [submitted, setSubmitted] = useState(false);
  const set = <K extends keyof BuildFormValues>(k: K, value: BuildFormValues[K]) => setV((p) => ({ ...p, [k]: value }));
  const topics = useQuery(topicsQuery);
  const tests = useQuery(testsQuery);
  const tree = topics.data?.topics ?? [];
  const subtopics = tree.find((t) => t.id === v.topic_id)?.subtopics ?? [];
  const errors = buildFormErrors(v);
  const valid = Object.keys(errors).length === 0;
  const body = toBuildRequest(v);
  const debounced = useDebounced(JSON.stringify(body), 400);
  const queryClient = useQueryClient();

  const preview = useQuery({
    queryKey: ["bank", "preview", debounced],
    queryFn: () => unwrap(api.admin.bank.builds.preview.$post({ json: JSON.parse(debounced) })),
    enabled: valid,
    retry: false,
  });
  const start = useMutation({
    mutationFn: () => unwrap(api.admin.bank.builds.$post({ json: body as never })),
    onSuccess: (r) => {
      toast(`Build started: ${r.build.total} question${r.build.total === 1 ? "" : "s"}. Drafts appear as each batch finishes.`);
      void queryClient.invalidateQueries({ queryKey: ["bank"] });
      onStarted(r.build.id);
      onClose();
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const err = (k: keyof BuildFormValues) => (submitted ? errors[k] : undefined);
  const toggleType = (t: QuestionType, on: boolean) => set("types", on ? [...new Set([...v.types, t])] : v.types.filter((x) => x !== t));
  const showTypes = v.target !== "type";
  const plan = preview.data?.plan;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>New bank build</DialogTitle>
          <DialogDescription>One run writes questions at several levels. They arrive as drafts for you to review.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            if (valid) start.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="What to cover">
              <NativeSelect
                value={v.target}
                onChange={(e) => {
                  const target = e.target.value as BuildFormValues["target"];
                  // A test build uses the test's own types unless some are ticked.
                  setV((p) => ({ ...p, target, types: target === "test" ? [] : p.types.length ? p.types : defaultBuildValues().types }));
                }}
              >
                {Object.entries(TARGET_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {(v.target === "test" || v.target === "type") && (
              <Field label="Test" error={err("test_id")} optional={v.target === "type"}>
                <NativeSelect value={v.test_id} onChange={(e) => set("test_id", e.target.value)}>
                  <option value="">{v.target === "type" ? "No test (use a topic)" : "Choose a test"}</option>
                  {(tests.data?.tests ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {(v.target === "topic" || v.target === "subtopic" || (v.target === "type" && !v.test_id)) && (
              <Field label="Topic" error={err("topic_id")}>
                <NativeSelect value={v.topic_id} onChange={(e) => setV((p) => ({ ...p, topic_id: e.target.value, subtopic_id: "" }))}>
                  <option value="">Choose a topic</option>
                  {tree.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {v.target === "subtopic" && (
              <Field label="Sub-topic" error={err("subtopic_id")}>
                <NativeSelect value={v.subtopic_id} disabled={!v.topic_id} onChange={(e) => set("subtopic_id", e.target.value)}>
                  <option value="">Choose a sub-topic</option>
                  {subtopics.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {v.target === "type" && (
              <Field label="Question type" error={err("type")}>
                <NativeSelect value={v.type} onChange={(e) => set("type", e.target.value as QuestionType)}>
                  <option value="">Choose a type</option>
                  {QUESTION_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </div>

          {showTypes && (
            <FieldSet legend="Question types" hint={v.target === "test" ? "Leave all unticked to use the test's own types." : undefined} error={err("types")}>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {QUESTION_TYPES.map((t) => (
                  <Label key={t} className="flex items-center gap-2 font-normal">
                    <Checkbox checked={v.types.includes(t)} onCheckedChange={(c) => toggleType(t, c === true)} />
                    {TYPE_LABELS[t]}
                  </Label>
                ))}
              </div>
            </FieldSet>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Levels">
              <NativeSelect value={v.spread} onChange={(e) => set("spread", e.target.value as BuildFormValues["spread"])}>
                {Object.entries(SPREAD_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {v.spread !== "explicit" && v.spread !== "gaps" && (
              <Field label="How many questions" hint={`Up to ${MAX_BUILD} in one build.`} error={err("count")}>
                <Input type="number" inputMode="numeric" min={1} max={MAX_BUILD} value={Number.isNaN(v.count) ? "" : v.count} onChange={(e) => set("count", e.target.valueAsNumber)} />
              </Field>
            )}
          </div>

          {v.spread === "range" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Lowest level" error={err("min")}>
                <NativeSelect value={v.min} onChange={(e) => set("min", Number(e.target.value))}>
                  {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABELS[l]}</option>)}
                </NativeSelect>
              </Field>
              <Field label="Highest level">
                <NativeSelect value={v.max} onChange={(e) => set("max", Number(e.target.value))}>
                  {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABELS[l]}</option>)}
                </NativeSelect>
              </Field>
            </div>
          )}
          {v.spread === "explicit" && (
            <FieldSet legend="Questions per level" error={err("counts")}>
              <div className="grid grid-cols-5 gap-2">
                {LEVELS.map((l, i) => (
                  <Field key={l} label={`Level ${l}`}>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={MAX_BUILD}
                      value={v.counts[i]}
                      onChange={(e) => set("counts", v.counts.map((n, j) => (j === i ? Math.max(0, e.target.valueAsNumber || 0) : n)))}
                    />
                  </Field>
                ))}
              </div>
            </FieldSet>
          )}
          {v.spread === "balanced" && (
            <Field label="Centre level" hint="Most questions at this level, fewer further away.">
              <NativeSelect value={v.center} onChange={(e) => set("center", Number(e.target.value))}>
                {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABELS[l]}</option>)}
              </NativeSelect>
            </Field>
          )}
          {v.spread === "gaps" && <p className="text-sm text-muted-foreground">The build makes what the coverage view says is missing, up to {MAX_BUILD} questions.</p>}

          <Field label="Notes for the AI" optional hint="Audience, focus areas, what a good answer shows, things to avoid.">
            <Textarea rows={3} maxLength={2000} value={v.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>

          <section aria-label="Plan" aria-live="polite" className="rounded-md border bg-muted/30 p-3 text-sm">
            {!valid ? (
              <p className="text-muted-foreground">Fill in the form to see the plan.</p>
            ) : preview.isPending ? (
              <p className="text-muted-foreground">Working out the plan…</p>
            ) : preview.isError ? (
              <p>{errorMessage(preview.error)}</p>
            ) : plan ? (
              <div className="grid gap-2">
                <p className="font-medium">
                  {plan.total} question{plan.total === 1 ? "" : "s"} for {plan.label}, in {plan.batches} batch{plan.batches === 1 ? "" : "es"}
                </p>
                <dl className="grid grid-cols-5 gap-2 text-center">
                  {LEVELS.map((l, i) => (
                    <div key={l} className="rounded border bg-background px-1 py-1.5">
                      <dt className="text-xs text-muted-foreground">Level {l}</dt>
                      <dd className="tabular-nums font-medium">{plan.by_level[i]}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-muted-foreground">
                  {Object.entries(plan.by_type).map(([t, n]) => `${TYPE_LABELS[t] ?? t}: ${n}`).join(" · ")}
                </p>
              </div>
            ) : null}
          </section>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={start.isPending || (valid && (preview.isError || plan?.total === 0))}>
              {start.isPending ? "Starting…" : "Start build"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
