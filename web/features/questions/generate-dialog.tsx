import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api, errorMessage, unwrap } from "@/lib/api";
import { FOCUS_LABELS, FOCUSES, QUESTION_TYPES, TYPE_LABELS } from "@/lib/format";
import type { TopicTree } from "@/lib/queries";

const schema = z.object({
  topic_id: z.string().min(1, "Choose a topic"),
  subtopic_id: z.string(),
  type: z.enum(QUESTION_TYPES),
  difficulty: z.string(),
  focus: z.string(),
  count: z.string().regex(/^([1-9]|10)$/, "Choose 1 to 10"),
  language: z.string().trim().max(40),
});
type Values = z.infer<typeof schema>;

/** Ask the Question Generator agent for draft questions; they land in the bank as drafts for review. */
export function GenerateDialog({ topics, defaults, onClose, onGenerated }: { topics: TopicTree; defaults?: { topic_id?: string; subtopic_id?: string }; onClose: () => void; onGenerated: (topicId: string) => void }) {
  const queryClient = useQueryClient();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { topic_id: defaults?.topic_id || topics[0]?.id || "", subtopic_id: defaults?.subtopic_id ?? "", type: "mcq_single", difficulty: "3", focus: "", count: "3", language: "" },
  });
  const topicId = form.watch("topic_id");
  const type = form.watch("type");
  const subtopics = topics.find((t) => t.id === topicId)?.subtopics ?? [];
  const gen = useMutation({
    mutationFn: (v: Values) =>
      unwrap(
        api.admin.questions.generate.$post({
          json: {
            topic_id: v.topic_id,
            subtopic_id: v.subtopic_id || null,
            type: v.type,
            difficulty: Number(v.difficulty),
            count: Number(v.count),
            ...(v.focus ? { focus: v.focus as (typeof FOCUSES)[number] } : {}),
            ...(v.language ? { language: v.language } : {}),
          },
        }),
      ),
    onSuccess: (r, v) => {
      const flagged = r.questions.filter((q) => q.scope_check === "fail").length;
      const replaced = r.rejected.length;
      toast(
        [
          `${r.questions.length} draft question${r.questions.length === 1 ? "" : "s"} added. Review and activate them.`,
          replaced ? `${replaced} went outside the scope and ${replaced === 1 ? "was" : "were"} written again.` : "",
          flagged ? `${flagged} ${flagged === 1 ? "is" : "are"} marked out of scope.` : "",
        ].filter(Boolean).join(" "),
      );
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
      onGenerated(v.topic_id);
      onClose();
    },
  });
  const { errors } = form.formState;
  return (
    <Dialog open onOpenChange={(o) => !o && !gen.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate questions with AI</DialogTitle>
          <DialogDescription>Generated questions are saved as drafts. Nothing reaches a test until you activate it.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => gen.mutate(v))} aria-busy={gen.isPending}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Topic" error={errors.topic_id?.message}>
              <NativeSelect {...form.register("topic_id", { onChange: () => form.setValue("subtopic_id", "") })}>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Sub-topic" optional>
              <NativeSelect {...form.register("subtopic_id")}>
                <option value="">Any</option>
                {subtopics.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Type">
              <NativeSelect {...form.register("type")}>
                {QUESTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Difficulty">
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
                <option value="">Let the agent choose</option>
                {FOCUSES.map((f) => (
                  <option key={f} value={f}>
                    {FOCUS_LABELS[f]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="How many" error={errors.count?.message}>
              <Input type="number" inputMode="numeric" min={1} max={10} {...form.register("count")} />
            </Field>
            {type === "coding" && (
              <Field label="Language" optional>
                <Input placeholder="e.g. typescript" {...form.register("language")} />
              </Field>
            )}
          </div>
          <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
            {gen.isPending ? "Generating drafts. This can take up to a minute." : ""}
          </p>
          {gen.isError && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {errorMessage(gen.error)}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={gen.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={gen.isPending}>
              {gen.isPending ? "Generating…" : "Generate drafts"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
