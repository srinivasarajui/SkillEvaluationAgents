import { Badge } from "@/components/ui/badge";
import { type ScopeCheck, SCOPE_CHECK } from "./model";

/** Scope check status of a bank question (pass / out of scope / not checked / allowed by staff). */
export function ScopeBadge({ status }: { status: string }) {
  const s = SCOPE_CHECK[(status in SCOPE_CHECK ? status : "pending") as ScopeCheck];
  return (
    <Badge variant={s.variant} title={s.hint}>
      {s.label}
    </Badge>
  );
}
