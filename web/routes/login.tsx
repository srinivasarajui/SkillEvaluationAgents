import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";
import { usePageTitle } from "@/components/page";
import { PublicLayout } from "@/components/public-layout";
import { LoginVideo } from "@/features/login-video";
import { SsoButtons } from "@/components/sso-buttons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { signInWithPassword } from "@/lib/auth";
import { homeFor, safeRedirect } from "@/lib/guards";
import { meQuery, signInOptionsQuery } from "@/lib/queries";

const search = z.object({ redirect: z.string().optional(), sso_error: z.string().optional() });

export const Route = createFileRoute("/login")({
  validateSearch: search,
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me) throw redirect({ to: safeRedirect(search.redirect) ?? homeFor(me) });
  },
  component: LoginPage,
});

const schema = z.object({
  identifier: z.string().trim().min(1, "Enter your username or email address"),
  password: z.string().min(1, "Enter your password"),
});
type Values = z.infer<typeof schema>;

function LoginPage() {
  usePageTitle("Sign in");
  const { redirect: target, sso_error } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const options = useQuery(signInOptionsQuery);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { identifier: "", password: "" } });
  const signIn = useMutation({
    mutationFn: (v: Values) => signInWithPassword(v.identifier, v.password),
    onSuccess: async () => {
      queryClient.removeQueries();
      const me = await queryClient.fetchQuery(meQuery);
      await navigate({ to: safeRedirect(target) ?? (me ? homeFor(me) : "/") });
    },
  });
  const { errors } = form.formState;
  const video = options.data?.login_video ?? null;
  return (
    <PublicLayout className={video ? "max-w-5xl" : undefined}>
      <div className={video ? "mt-6 grid items-start gap-8 sm:mt-12 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]" : undefined}>
      <Card className={video ? undefined : "mt-6 sm:mt-12"}>
        <CardHeader>
          <CardTitle as="h1" className="text-2xl">
            Sign in
          </CardTitle>
          <CardDescription>Use the username and password you chose when you accepted your invitation.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          {sso_error && (
            <Alert variant="destructive">
              <AlertTitle>Single sign-on didn't work</AlertTitle>
              <AlertDescription>Accounts are by invitation only. Sign in with the email address your invitation was sent to, or ask an administrator.</AlertDescription>
            </Alert>
          )}
          {options.data && !options.data.configured && (
            <Alert variant="warning">
              <AlertTitle>Sign-in isn't set up yet</AlertTitle>
              <AlertDescription>The server needs a BETTER_AUTH_SECRET. See the README.</AlertDescription>
            </Alert>
          )}
          <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => signIn.mutate(v))}>
            <Field label="Username or email" error={errors.identifier?.message}>
              <Input autoComplete="username" autoCapitalize="none" spellCheck={false} {...form.register("identifier")} />
            </Field>
            <Field label="Password" error={errors.password?.message}>
              <Input type="password" autoComplete="current-password" {...form.register("password")} />
            </Field>
            {signIn.isError && (
              <p role="alert" className="text-sm font-medium text-destructive">
                {errorMessage(signIn.error)}
              </p>
            )}
            <Button type="submit" disabled={signIn.isPending} className="w-full">
              {signIn.isPending ? "Signing in…" : "Sign in"}
            </Button>
          </form>
          <SsoButtons callbackURL={safeRedirect(target) ?? "/"} verb="Sign in" />
          <p className="text-sm text-muted-foreground">
            Taking a test? Open the private link from your invitation email. You don't need to sign in.
          </p>
        </CardContent>
      </Card>
      {video && <LoginVideo video={video} caption={options.data?.login_video_caption} />}
      </div>
    </PublicLayout>
  );
}
