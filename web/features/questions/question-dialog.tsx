import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { Controller, useFieldArray, useForm, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { Field, FieldSet } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, unwrap } from "@/lib/api";
import { FOCUS_LABELS, FOCUSES, QUESTION_TYPES, TYPE_LABELS } from "@/lib/format";
import type { Question, TopicTree } from "@/lib/queries";
import { emptyQuestion, fromQuestion, questionFormSchema, type QuestionFormValues, toBody } from "./model";

type Form = UseFormReturn<QuestionFormValues>;

/** Create or edit a bank question. Every type has its own fields; the answer key is edited here too. */
export function QuestionDialog({ question, topics, defaults, onClose }: { question?: Question; topics: TopicTree; defaults?: { topic_id?: string; subtopic_id?: string }; onClose: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<QuestionFormValues>({
    resolver: zodResolver(questionFormSchema),
    defaultValues: question ? fromQuestion(question) : emptyQuestion("mcq_single", defaults?.topic_id || topics[0]?.id || "", defaults?.subtopic_id ?? ""),
  });
  const type = form.watch("type");
  const topicId = form.watch("topic_id");
  const subtopics = topics.find((t) => t.id === topicId)?.subtopics ?? [];
  const save = useMutation({
    mutationFn: async (v: QuestionFormValues) => {
      const body = toBody(v);
      if (question) return unwrap(api.admin.questions[":id"].$patch({ param: { id: question.id }, json: { ...body, status: v.status } }));
      return unwrap(api.admin.questions.$post({ json: { ...body, topic_id: v.topic_id, subtopic_id: v.subtopic_id || null, status: v.status } as never }));
    },
    onSuccess: () => {
      toast(question ? "Question saved" : "Question added");
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
      onClose();
    },
  });
  const { errors } = form.formState;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{question ? "Edit question" : "New question"}</DialogTitle>
          <DialogDescription>{question ? `${TYPE_LABELS[question.type]} · used ${question.times_used} times` : "Write a question for the bank. Test takers never see the answer key."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Topic" error={errors.topic_id?.message}>
              <NativeSelect disabled={!!question} {...form.register("topic_id", { onChange: () => form.setValue("subtopic_id", "") })}>
                <option value="">Choose a topic</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Sub-topic" optional>
              <NativeSelect disabled={!!question} {...form.register("subtopic_id")}>
                <option value="">None</option>
                {subtopics.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Type">
              <NativeSelect
                disabled={!!question}
                {...form.register("type", {
                  onChange: (e) => {
                    const keep = form.getValues();
                    form.reset({ ...emptyQuestion(e.target.value, keep.topic_id, keep.subtopic_id), prompt: keep.prompt, status: keep.status, difficulty: keep.difficulty });
                  },
                })}
              >
                {QUESTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Field label="Question" error={errors.prompt?.message} hint="Plain text. Use `backticks` for inline code and ``` for code blocks.">
            <Textarea rows={4} {...form.register("prompt")} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Difficulty" hint="1 = easiest, 5 = hardest" error={errors.difficulty?.message}>
              <NativeSelect {...form.register("difficulty")}>
                {[1, 2, 3, 4, 5].map((d) => (
                  <option key={d} value={String(d)}>
                    {d}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Focus">
              <NativeSelect {...form.register("focus")}>
                {FOCUSES.map((f) => (
                  <option key={f} value={f}>
                    {FOCUS_LABELS[f]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Status" hint="Only active questions are used in tests.">
              <NativeSelect {...form.register("status")}>
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="retired">Retired</option>
              </NativeSelect>
            </Field>
          </div>
          {(type === "mcq_single" || type === "mcq_multi") && <ChoiceFields form={form} multi={type === "mcq_multi"} />}
          {type === "matching" && <MatchingFields form={form} />}
          {type === "ordering" && <OrderingFields form={form} />}
          {(type === "text" || type === "coding") && <OpenFields form={form} coding={type === "coding"} />}
          {save.isError && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Saving…" : question ? "Save question" : "Add question"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ChoiceFields({ form, multi }: { form: Form; multi: boolean }) {
  const id = useId();
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "options" });
  const correct = form.watch("correct");
  const max = multi ? 8 : 6;
  const min = multi ? 3 : 2;
  const errors = form.formState.errors;
  return (
    <FieldSet legend="Options" hint={multi ? "Tick every correct option." : "Choose the one correct option."} error={errors.options?.message ?? errors.options?.root?.message ?? errors.correct?.message}>
      {fields.map((f, i) => (
        <div key={f.id} className="flex items-center gap-2">
          {multi ? (
            <Checkbox
              aria-label={`Option ${i + 1} is correct`}
              checked={correct.includes(i)}
              onCheckedChange={(c) => form.setValue("correct", c === true ? [...correct, i] : correct.filter((x) => x !== i), { shouldValidate: form.formState.isSubmitted })}
            />
          ) : (
            <input
              type="radio"
              name={`${id}-correct`}
              aria-label={`Option ${i + 1} is correct`}
              checked={correct[0] === i}
              onChange={() => form.setValue("correct", [i], { shouldValidate: form.formState.isSubmitted })}
              className="size-4 accent-primary"
            />
          )}
          <Input aria-label={`Option ${i + 1}`} {...form.register(`options.${i}.value`)} />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove option ${i + 1}`}
            disabled={fields.length <= min}
            onClick={() => {
              remove(i);
              form.setValue("correct", correct.filter((x) => x !== i).map((x) => (x > i ? x - 1 : x)));
            }}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="w-fit" disabled={fields.length >= max} onClick={() => append({ value: "" })}>
        <Plus aria-hidden /> Add option
      </Button>
      <Field label="Explanation" optional hint="Shown to reviewers with the answer, never to test takers.">
        <Textarea rows={2} {...form.register("explanation")} />
      </Field>
    </FieldSet>
  );
}

function MatchingFields({ form }: { form: Form }) {
  const pairs = useFieldArray({ control: form.control, name: "pairs" });
  const extra = useFieldArray({ control: form.control, name: "distractors" });
  const errors = form.formState.errors;
  return (
    <>
      <FieldSet legend="Pairs" hint="Each item and its correct match. Test takers see the matches shuffled." error={errors.pairs?.message ?? errors.pairs?.root?.message}>
        {pairs.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
            <Input aria-label={`Item ${i + 1}`} placeholder="Item" {...form.register(`pairs.${i}.left`)} />
            <Input aria-label={`Match for item ${i + 1}`} placeholder="Its match" {...form.register(`pairs.${i}.right`)} />
            <Button variant="ghost" size="icon-sm" aria-label={`Remove pair ${i + 1}`} disabled={pairs.fields.length <= 3} onClick={() => pairs.remove(i)}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" className="w-fit" disabled={pairs.fields.length >= 8} onClick={() => pairs.append({ left: "", right: "" })}>
          <Plus aria-hidden /> Add pair
        </Button>
      </FieldSet>
      <FieldSet legend="Extra answers (optional)" hint="Up to 3 answers that match nothing." error={errors.distractors?.message ?? errors.distractors?.root?.message}>
        {extra.fields.map((f, i) => (
          <div key={f.id} className="flex items-center gap-2">
            <Input aria-label={`Extra answer ${i + 1}`} {...form.register(`distractors.${i}.value`)} />
            <Button variant="ghost" size="icon-sm" aria-label={`Remove extra answer ${i + 1}`} onClick={() => extra.remove(i)}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" className="w-fit" disabled={extra.fields.length >= 3} onClick={() => extra.append({ value: "" })}>
          <Plus aria-hidden /> Add extra answer
        </Button>
      </FieldSet>
    </>
  );
}

function OrderingFields({ form }: { form: Form }) {
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "items" });
  const errors = form.formState.errors;
  return (
    <FieldSet legend="Steps in the correct order" hint="Test takers see them shuffled." error={errors.items?.message ?? errors.items?.root?.message}>
      <ol className="grid gap-2">
        {fields.map((f, i) => (
          <li key={f.id} className="flex items-center gap-2">
            <span className="w-6 text-sm text-muted-foreground tabular-nums" aria-hidden>
              {i + 1}.
            </span>
            <Input aria-label={`Step ${i + 1}`} {...form.register(`items.${i}.value`)} />
            <Button variant="ghost" size="icon-sm" aria-label={`Remove step ${i + 1}`} disabled={fields.length <= 3} onClick={() => remove(i)}>
              <Trash2 aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      <Button variant="outline" size="sm" className="w-fit" disabled={fields.length >= 8} onClick={() => append({ value: "" })}>
        <Plus aria-hidden /> Add step
      </Button>
    </FieldSet>
  );
}

function OpenFields({ form, coding }: { form: Form; coding: boolean }) {
  const errors = form.formState.errors;
  return (
    <div className="grid gap-4">
      {coding && (
        <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
          <Field label="Language" error={errors.language?.message}>
            <Input {...form.register("language")} />
          </Field>
          <Field label="Starter code" optional>
            <Controller control={form.control} name="starter_code" render={({ field }) => <Textarea rows={4} className="font-mono text-sm" spellCheck={false} {...field} />} />
          </Field>
        </div>
      )}
      <Field label="Rubric" hint="What a good answer covers. The AI grader scores against it." error={errors.rubric?.message}>
        <Textarea rows={3} {...form.register("rubric")} />
      </Field>
      <Field label={coding ? "Reference solution" : "Model answer"} error={errors.reference_answer?.message}>
        <Textarea rows={4} className={coding ? "font-mono text-sm" : undefined} spellCheck={!coding} {...form.register("reference_answer")} />
      </Field>
    </div>
  );
}
