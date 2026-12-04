import { Badge } from "@/components/ui/badge";
import { statusInfo } from "@/lib/format";

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = statusInfo(status);
  return <Badge variant={s.tone}>{label ?? s.label}</Badge>;
}
