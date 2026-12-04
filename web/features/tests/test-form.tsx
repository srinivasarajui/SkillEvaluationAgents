import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Field, FieldSet } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ProctoringLevelField } from "@/features/proctoring/level-field";
import { ApiError, errorMessage } from "@/lib/api";
import { QUESTION_TYPES, SOURCE_MODE_LABELS, TYPE_LABELS, VISIBILITY_LABELS } from "@/lib/format";
import type { TestDetail, TopicTree } from "@/lib/queries";

/** Allowed surprise rates (FR-61): the share of questions, from the 5th on, that may deliberately be easier or harder. */
export const SURPRISE_RATES = ["0", "0.05", "0.1", "0.15", "0.2"] as const;

const intIn = (min: number, max: number, what: string) =>
  z.string().regex(/^\d+$/, `Enter a whole number`).refine((v) => Number(v) >= min && Number(v) <= max, `${what} must be ${min} to ${max}`);

const schema = z
  .object({
    title: z.string().trim().min(1, "Give the test a title").max(200),
    description: z.string().trim().max(5000),
    purpose: z.enum(["hiring", "internal"]),
    duration_minutes: intIn(5, 300, "Time limit"),
    start_difficulty: z.string(),
    max_questions: intIn(1, 200, "Maximum questions"),
    question_types: z.array(z.enum(QUESTION_TYPES)).min(1, "Choose at least one question type"),
    source_mode: z.enum(["hybrid", "bank_only", "ai_only"]),
    max_followups: z.enum(["0", "1", "2", "3"]),
    surprise_rate: z.enum(SURPRISE_RATES),
    report_visibility: z.enum(["", "evaluator", "candidate_summary", "candidate_full"]),
    proctoring_level: z.enum(["", "off", "browser", "camera"]),
    topics: z.array(z.object({ topic_id: z.string(), selected: z.boolean(), weight: z.string(), subtopic_ids: z.array(z.string()) })),
  })
  .superRefine((v, ctx) => {
    const chosen = v.topics.filter((t) => t.selected);
    if (!chosen.length) ctx.addIssue({ code: "custom", path: ["topics"], message: "Choose at least one topic" });
    for (const t of chosen) {
      const w = Number(t.weight);
      if (!(w > 0 && w <= 100)) ctx.addIssue({ code: "custom", path: ["topics"], message: "Weights must be more than 0 and at most 100" });
    }
  });
export type TestFormValues = z.infer<typeof schema>;

export function testFormDefaults(tree: TopicTree, test?: TestDetail): TestFormValues {
  const picked = new Map((test?.topics ?? []).map((t) => [t.topic_id, t]));
  return {
    title: test?.title ?? "",
    description: test?.description ?? "",
    purpose: test?.purpose ?? "hiring",
    duration_minutes: String(test?.duration_minutes ?? 45),
    start_difficulty: String(test?.start_difficulty ?? 3),
    max_questions: String(test?.max_questions ?? 40),
    question_types: (test?.question_types as TestFormValues["question_types"] | undefined) ?? [...QUESTION_TYPES],
    source_mode: test?.source_mode ?? "hybrid",
    max_followups: String(test ? (test.followups_enabled ? test.max_followups : 0) : 1) as TestFormValues["max_followups"],
    surprise_rate: (SURPRISE_RATES.find((r) => Number(r) === Number(test?.surprise_rate ?? 0.15)) ?? "0.15") as TestFormValues["surprise_rate"],
    report_visibility: test?.report_visibility ?? "",
    proctoring_level: ((test as { proctoring_level?: TestFormValues["proctoring_level"] } | undefined)?.proctoring_level ?? ""),
    topics: tree.map((t) => ({
      topic_id: t.id,
      selected: picked.has(t.id),
      weight: String(picked.get(t.id)?.weight ?? 1),
      subtopic_ids: picked.get(t.id)?.subtopic_ids ?? [],
    })),
  };
}

export function toTestBody(v: TestFormValues) {
  const followups = Number(v.max_followups);
  return {
    title: v.title,
    description: v.description,
    purpose: v.purpose,
    duration_minutes: Number(v.duration_minutes),
    start_difficulty: Number(v.start_difficulty),
    max_questions: Number(v.max_questions),
    question_types: v.question_types,
    source_mode: v.source_mode,
    followups_enabled: followups > 0,
    max_followups: followups,
    surprise_rate: Number(v.surprise_rate),
    ...(v.report_visibility ? { report_visibility: v.report_visibility } : {}),
    ...(v.proctoring_level ? { proctoring_level: v.proctoring_level } : {}),
    topics: v.topics.filter((t) => t.selected).map((t) => ({ topic_id: t.topic_id, weight: Number(t.weight), subtopic_ids: t.subtopic_ids })),
  };
}

/** Create or edit a draft test: what it covers, how long, which question types, and who sees the report. */
export function TestForm({ tree, test, submitLabel, onSubmit, cancelTo }: { tree: TopicTree; test?: TestDetail; submitLabel: string; onSubmit: (body: ReturnType<typeof toTestBody>) => Promise<unknown>; cancelTo: { to: string; params?: Record<string, string> } }) {
  const form = useForm<TestFormValues>({ resolver: zodResolver(schema), defaultValues: testFormDefaults(tree, test) });
  const save = useMutation({ mutationFn: (v: TestFormValues) => onSubmit(toTestBody(v)) });
  const { errors } = form.formState;
  const topics = form.watch("topics");
  const purpose = form.watch("purpose");
  const types = form.watch("question_types");
  const proctoringLevel = form.watch("proctoring_level");
  const fieldErrors = save.error instanceof ApiError ? save.error.fieldErrors() : {};

  return (
    <form className="grid gap-6 [&>*]:min-w-0" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
      <Card>
        <CardHeader>
          <CardTitle>About the test</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field label="Title" error={errors.title?.message ?? fieldErrors.title}>
              <Input placeholder="e.g. Senior frontend engineer" {...form.register("title")} />
            </Field>
            <Field label="Purpose" hint={purpose === "hiring" ? "Candidates. Reports go to evaluators by default." : "Employees. They see their full report by default."}>
              <NativeSelect {...form.register("purpose")}>
                <option value="hiring">Hiring</option>
                <option value="internal">Internal (employees)</option>
              </NativeSelect>
            </Field>
          </div>
          <Field label="Description shown to the person" optional>
            <Textarea rows={3} {...form.register("description")} />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Topics</CardTitle>
          <CardDescription>Weights set how much each topic counts in the overall score. With no sub-topics ticked, the whole topic is in scope.</CardDescription>
        </CardHeader>
        <CardContent>
          {tree.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No topics yet.{" "}
              <Link to="/admin/topics" className="underline">
                Add topics
              </Link>{" "}
              first.
            </p>
          ) : (
            <FieldSet legend="Topics in this test" error={errors.topics?.message ?? errors.topics?.root?.message}>
              <ul className="grid gap-3">
                {tree.map((t, i) => (
                  <li key={t.id} className="grid gap-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                      <Controller
                        control={form.control}
                        name={`topics.${i}.selected`}
                        render={({ field }) => (
                          <Label className="font-medium">
                            <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />
                            {t.name}
                          </Label>
                        )}
                      />
                      {topics[i]?.selected && (
                        <div className="flex items-center gap-2">
                          <Label htmlFor={`weight-${t.id}`} className="font-normal text-muted-foreground">
                            Weight
                          </Label>
                          <Input id={`weight-${t.id}`} type="number" inputMode="decimal" step="0.1" min="0.1" className="w-24" {...form.register(`topics.${i}.weight`)} />
                        </div>
                      )}
                    </div>
                    {topics[i]?.selected && t.subtopics.length > 0 && (
                      <Controller
                        control={form.control}
                        name={`topics.${i}.subtopic_ids`}
                        render={({ field }) => (
                          <fieldset className="flex flex-wrap gap-x-5 gap-y-2 pl-6">
                            <legend className="sr-only">Sub-topics of {t.name}</legend>
                            {t.subtopics.map((s) => (
                              <Label key={s.id} className="font-normal">
                                <Checkbox
                                  checked={field.value.includes(s.id)}
                                  onCheckedChange={(c) => field.onChange(c === true ? [...field.value, s.id] : field.value.filter((x) => x !== s.id))}
                                />
                                {s.name}
                              </Label>
                            ))}
                          </fieldset>
                        )}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </FieldSet>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>How it runs</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Time limit (minutes)" error={errors.duration_minutes?.message}>
              <Input type="number" inputMode="numeric" min={5} max={300} {...form.register("duration_minutes")} />
            </Field>
            <Field label="Maximum questions" error={errors.max_questions?.message}>
              <Input type="number" inputMode="numeric" min={1} max={200} {...form.register("max_questions")} />
            </Field>
            <Field label="Starting difficulty" hint="1 = easiest, 5 = hardest">
              <NativeSelect {...form.register("start_difficulty")}>
                {[1, 2, 3, 4, 5].map((d) => (
                  <option key={d} value={String(d)}>
                    {d}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Where questions come from">
              <NativeSelect {...form.register("source_mode")}>
                {Object.entries(SOURCE_MODE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Follow-up questions" hint="'Why' questions after written and coding answers.">
              <NativeSelect {...form.register("max_followups")}>
                <option value="0">None</option>
                <option value="1">Up to 1 per question</option>
                <option value="2">Up to 2 per question</option>
                <option value="3">Up to 3 per question</option>
              </NativeSelect>
            </Field>
            <Field label="Occasional surprises" hint="Now and then, from the 5th question, a question a little easier or harder than expected. It never changes how the score is worked out.">
              <NativeSelect {...form.register("surprise_rate")}>
                {SURPRISE_RATES.map((r) => (
                  <option key={r} value={r}>
                    {r === "0" ? "None" : `About ${Math.round(Number(r) * 100)}% of questions`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Report visible to the person">
              <NativeSelect {...form.register("report_visibility")}>
                {!test && <option value="">Default for the purpose</option>}
                {Object.entries(VISIBILITY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <ProctoringLevelField register={form.register("proctoring_level")} value={proctoringLevel} purpose={purpose} allowDefault={!test} error={fieldErrors.proctoring_level} />
          </div>
          <Controller
            control={form.control}
            name="question_types"
            render={({ field }) => (
              <FieldSet legend="Question types" error={errors.question_types?.message}>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {QUESTION_TYPES.map((t) => (
                    <Label key={t} className="font-normal">
                      <Checkbox checked={types.includes(t)} onCheckedChange={(c) => field.onChange(c === true ? [...field.value, t] : field.value.filter((x) => x !== t))} />
                      {TYPE_LABELS[t]}
                    </Label>
                  ))}
                </div>
              </FieldSet>
            )}
          />
        </CardContent>
      </Card>

      {save.isError && (
        <p role="alert" className="text-sm font-medium text-destructive">
          {errorMessage(save.error)}
        </p>
      )}
      <div className="flex gap-3">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : submitLabel}
        </Button>
        <Button variant="outline" asChild>
          <Link to={cancelTo.to} params={cancelTo.params}>
            Cancel
          </Link>
        </Button>
      </div>
    </form>
  );
}
