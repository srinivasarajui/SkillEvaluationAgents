import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { CopyField } from "@/components/copy-field";
import { Field, FieldSet } from "@/components/field";
import { MailStatus } from "@/components/mail-status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { ProctoringOverrideFields } from "@/features/proctoring/level-field";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cohortsQuery, teamsQuery } from "@/lib/queries";

const schema = z.object({
  name: z.string().trim().min(1, "Enter the person's name").max(200),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
  kind: z.enum(["candidate", "employee"]),
  delivery: z.enum(["link", "account"]),
  notify: z.boolean(),
  /** "" uses the test's default cohort. */
  cohort_id: z.string(),
  /** "" keeps the person's current team. */
  team_id: z.string(),
  proctoring_level: z.enum(["", "off", "browser", "camera"]),
  proctoring_override_reason: z.string().trim().max(500),
}).refine((v) => !v.proctoring_level || !!v.proctoring_override_reason, {
  path: ["proctoring_override_reason"],
  message: "Give a reason for changing the proctoring level",
});
type Values = z.infer<typeof schema>;

/**
 * The request body: empty group choices are left out so the server applies its defaults, and the proctoring
 * override is sent only when a level was chosen (with its reason).
 */
export function inviteBody(v: Omit<Values, "proctoring_level" | "proctoring_override_reason"> & Partial<Pick<Values, "proctoring_level" | "proctoring_override_reason">>) {
  const { cohort_id, team_id, proctoring_level, proctoring_override_reason, ...rest } = v;
  return {
    ...rest,
    ...(cohort_id ? { cohort_id } : {}),
    ...(team_id ? { team_id } : {}),
    ...(proctoring_level ? { proctoring_level, proctoring_override_reason } : {}),
  };
}
type Invited = InferResponseType<(typeof api.admin.tests)[":id"]["invitations"]["$post"], 201>;

/**
 * Invite someone to a published test. Delivery: a private link (default for candidates) or their
 * account's My tests (default for employees). The private link is always shown so it can be copied.
 */
export function InviteForm({ testId }: { testId: string }) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<Invited | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "", email: "", kind: "candidate", delivery: "link", notify: true, cohort_id: "", team_id: "",
      proctoring_level: "", proctoring_override_reason: "",
    },
  });
  const cohorts = useQuery(cohortsQuery);
  const teams = useQuery(teamsQuery);
  const activeCohorts = (cohorts.data?.cohorts ?? []).filter((c) => !c.archived);
  const activeTeams = (teams.data?.teams ?? []).filter((t) => !t.archived);
  const invite = useMutation({
    mutationFn: (v: Values) => unwrap(api.admin.tests[":id"].invitations.$post({ param: { id: testId }, json: inviteBody(v) })),
    onSuccess: (r) => {
      setResult(r);
      form.reset({
        name: "", email: "", kind: form.getValues("kind"), delivery: form.getValues("delivery"), notify: form.getValues("notify"),
        cohort_id: form.getValues("cohort_id"), team_id: "", proctoring_level: "", proctoring_override_reason: "",
      });
      void queryClient.invalidateQueries({ queryKey: ["tests", testId, "sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  const { errors } = form.formState;
  const fieldErrors = invite.error instanceof ApiError ? invite.error.fieldErrors() : {};
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite someone</CardTitle>
        <CardDescription>Each person gets their own private session. Invitations work for 7 days by default.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 [&>*]:min-w-0">
        <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => invite.mutate(v))}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name?.message ?? fieldErrors.name}>
              <Input autoComplete="off" {...form.register("name")} />
            </Field>
            <Field label="Email" error={errors.email?.message ?? fieldErrors.email}>
              <Input type="email" autoComplete="off" {...form.register("email")} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Controller
              control={form.control}
              name="kind"
              render={({ field }) => (
                <FieldSet legend="Who is it?">
                  <RadioGroup
                    value={field.value}
                    onValueChange={(v) => {
                      field.onChange(v);
                      if (!form.getFieldState("delivery").isDirty) form.setValue("delivery", v === "employee" ? "account" : "link");
                    }}
                    className="gap-2"
                  >
                    <Label className="font-normal">
                      <RadioGroupItem value="candidate" /> Candidate (hiring)
                    </Label>
                    <Label className="font-normal">
                      <RadioGroupItem value="employee" /> Employee
                    </Label>
                  </RadioGroup>
                </FieldSet>
              )}
            />
            <Controller
              control={form.control}
              name="delivery"
              render={({ field }) => (
                <FieldSet legend="How they take it">
                  <RadioGroup value={field.value} onValueChange={(v) => form.setValue("delivery", v as Values["delivery"], { shouldDirty: true })} className="gap-2">
                    <Label className="font-normal">
                      <RadioGroupItem value="link" /> Private link only
                    </Label>
                    <Label className="font-normal">
                      <RadioGroupItem value="account" /> With an account (My tests)
                    </Label>
                  </RadioGroup>
                </FieldSet>
              )}
            />
          </div>
          {(activeCohorts.length > 0 || activeTeams.length > 0) && (
            <div className="grid gap-4 sm:grid-cols-2">
              {activeCohorts.length > 0 && (
                <Field label="Cohort" hint="The drive or batch this person belongs to. Questions are spread so a cohort sees varied ones." error={fieldErrors.cohort_id}>
                  <NativeSelect {...form.register("cohort_id")}>
                    <option value="">The test's default</option>
                    {activeCohorts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              {activeTeams.length > 0 && (
                <Field label="Team" hint="For employees. Choosing one also records it on the person." error={fieldErrors.team_id}>
                  <NativeSelect {...form.register("team_id")}>
                    <option value="">Their current team</option>
                    {activeTeams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              )}
            </div>
          )}
          <ProctoringOverrideFields
            testId={testId}
            level={form.watch("proctoring_level")}
            levelField={form.register("proctoring_level")}
            reasonField={form.register("proctoring_override_reason")}
            reasonError={errors.proctoring_override_reason?.message ?? fieldErrors.proctoring_override_reason}
          />
          <Controller
            control={form.control}
            name="notify"
            render={({ field }) => (
              <Label className="font-normal">
                <Switch checked={field.value} onCheckedChange={field.onChange} /> Email the invitation
              </Label>
            )}
          />
          {invite.isError && !Object.keys(fieldErrors).length && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {errorMessage(invite.error)}
            </p>
          )}
          <div>
            <Button type="submit" disabled={invite.isPending}>
              {invite.isPending ? "Inviting…" : "Invite"}
            </Button>
          </div>
        </form>
        {result && (
          <Alert variant="success" aria-live="polite">
            <AlertTitle>
              {result.person.name} is invited ({result.delivery === "account" ? "with an account" : "private link"})
            </AlertTitle>
            <AlertDescription className="grid w-full gap-4 text-foreground">
              <CopyField
                label="Private test link"
                value={result.url}
                hint={`Shown once: only a fingerprint is stored. Works until ${formatDate(result.invite_expires_at)}. Don't share it with anyone else.`}
              />
              {result.account?.accept_url && (
                <CopyField label="Account invitation link" value={result.account.accept_url} hint="They choose a username and password, then find the test under My tests." />
              )}
              {result.account?.status === "has_account" && <p className="text-sm">They already have an account: the test is waiting under their My tests.</p>}
              <MailStatus email={result.email} to={result.person.email} />
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
