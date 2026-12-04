import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";
import { SSO_LABELS, signInWithSso, type SsoProvider } from "@/lib/auth";
import { signInOptionsQuery } from "@/lib/queries";

/** "Continue with Google / Microsoft", shown only for providers the server has configured. */
export function SsoButtons({ callbackURL, requestSignUp, verb = "Continue" }: { callbackURL: string; requestSignUp?: boolean; verb?: string }) {
  const options = useQuery(signInOptionsQuery);
  const start = useMutation({ mutationFn: (p: SsoProvider) => signInWithSso(p, { callbackURL, requestSignUp }) });
  const providers = (Object.keys(SSO_LABELS) as SsoProvider[]).filter((p) => options.data?.sso[p]);
  if (!providers.length) return null;
  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      {providers.map((p) => (
        <Button key={p} variant="outline" className="w-full" disabled={start.isPending} onClick={() => start.mutate(p)}>
          {start.isPending && start.variables === p ? `Opening ${SSO_LABELS[p]}…` : `${verb} with ${SSO_LABELS[p]}`}
        </Button>
      ))}
      {start.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(start.error)}
        </p>
      )}
    </div>
  );
}
