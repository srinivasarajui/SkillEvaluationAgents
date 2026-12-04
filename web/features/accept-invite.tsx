import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";
import { usePageTitle } from "@/components/page";
import { PublicLayout } from "@/components/public-layout";
import { SsoButtons } from "@/components/sso-buttons";
import { ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { formatDate } from "@/lib/format";

const schema = z
  .object({
    name: z.string().trim().min(1, "Enter your name").max(200),
    username: z
      .string()
      .trim()
      .min(3, "Use at least 3 characters")
      .max(30, "Use at most 30 characters")
      .regex(/^[a-zA-Z0-9_.]+$/, "Use letters, digits, '.' and '_' only"),
    password: z.string().min(10, "Use at least 10 characters").max(128, "Use at most 128 characters"),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { message: "The passwords don't match", path: ["confirm"] });
type Values = z.infer<typeof schema>;

/** Accept an account invitation: choose a username and password, or continue with SSO. */
export function AcceptInvitePage({ token }: { token: string }) {
  usePageTitle("Accept your invitation");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const info = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => unwrap(api.invitations[":token"].$get({ param: { token } })),
    enabled: !!token,
  });
  const form = useForm<Values>({ resolver: zodResolver(schema), values: { name: info.data?.name ?? "", username: "", password: "", confirm: "" }, resetOptions: { keepDirtyValues: true } });
  const accept = useMutation({
    mutationFn: (v: Values) => unwrap(api.invitations[":token"].accept.$post({ param: { token }, json: { username: v.username, password: v.password, name: v.name } })),
    onSuccess: async (r) => {
      queryClient.removeQueries();
      await navigate({ to: r.redirect_to });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && /username/i.test(e.message)) form.setError("username", { message: e.message });
    },
  });
  const { errors } = form.formState;

  if (!token) {
    return (
      <PublicLayout>
        <h1 className="mt-12 text-2xl font-semibold">This invitation link is incomplete</h1>
        <p className="mt-2 text-muted-foreground">Open the full link from your invitation email.</p>
      </PublicLayout>
    );
  }
  if (info.isPending) {
    return (
      <PublicLayout>
        <h1 className="sr-only">Accept your invitation</h1>
        <LoadingState label="Checking your invitation" className="mt-12" />
      </PublicLayout>
    );
  }
  if (info.isError) {
    const gone = info.error instanceof ApiError && (info.error.status === 404 || info.error.status === 410);
    return (
      <PublicLayout>
        <h1 className="mt-12 mb-4 text-2xl font-semibold">{gone ? "This invitation can't be used" : "We couldn't open your invitation"}</h1>
        {gone ? (
          <div className="grid gap-4">
            <p className="text-muted-foreground">{info.error instanceof ApiError && info.error.status === 404 ? "The link isn't valid. Check that you opened the full link from your email." : errorMessage(info.error)}</p>
            <Button asChild variant="outline" className="w-fit">
              <Link to="/login">Go to sign in</Link>
            </Button>
          </div>
        ) : (
          <ErrorState error={info.error} onRetry={() => info.refetch()} />
        )}
      </PublicLayout>
    );
  }

  const inv = info.data;
  return (
    <PublicLayout>
      <Card className="mt-6 sm:mt-12">
        <CardHeader>
          <CardTitle as="h1" className="text-2xl">
            {inv.kind === "staff" ? "Join the Ardhamaindha? console" : "Create your account"}
          </CardTitle>
          <CardDescription>
            For <span className="font-medium text-foreground">{inv.email}</span>. This invitation works once, until {formatDate(inv.expires_at)}.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          {inv.account_exists ? (
            <Alert variant="info">
              <AlertTitle>You already have an account</AlertTitle>
              <AlertDescription>
                <p>Sign in with it instead.</p>
                <Button asChild size="sm" className="mt-2">
                  <Link to="/login">Sign in</Link>
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => accept.mutate(v))}>
                <Field label="Your name" error={errors.name?.message}>
                  <Input autoComplete="name" {...form.register("name")} />
                </Field>
                <Field label="Username" hint="3–30 letters, digits, '.' or '_'. You'll sign in with it." error={errors.username?.message}>
                  <Input autoComplete="username" autoCapitalize="none" spellCheck={false} {...form.register("username")} />
                </Field>
                <Field label="Password" hint="At least 10 characters. A passphrase is easiest to remember." error={errors.password?.message}>
                  <Input type="password" autoComplete="new-password" {...form.register("password")} />
                </Field>
                <Field label="Repeat the password" error={errors.confirm?.message}>
                  <Input type="password" autoComplete="new-password" {...form.register("confirm")} />
                </Field>
                {accept.isError && !(accept.error instanceof ApiError && /username/i.test(accept.error.message)) && (
                  <p role="alert" className="text-sm font-medium text-destructive">
                    {errorMessage(accept.error)}
                  </p>
                )}
                <Button type="submit" disabled={accept.isPending} className="w-full">
                  {accept.isPending ? "Creating your account…" : "Create account and sign in"}
                </Button>
              </form>
              <SsoButtons callbackURL={inv.redirect_to} requestSignUp verb="Continue" />
              {(inv.sso.google || inv.sso.microsoft) && (
                <p className="text-xs text-muted-foreground">Single sign-on works only with the account for {inv.email}.</p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </PublicLayout>
  );
}
