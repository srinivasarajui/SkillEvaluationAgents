import { Check, Copy } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A read-only link with a Copy button. Copy result is announced politely. */
export function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const id = useId();
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("yes");
    } catch {
      setCopied("failed");
      document.getElementById(id)?.focus();
      (document.getElementById(id) as HTMLInputElement | null)?.select();
    }
    setTimeout(() => setCopied(null), 2500);
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} aria-describedby={hint ? `${id}-hint` : undefined} />
        <Button variant="outline" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
          {copied === "yes" ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span className="hidden sm:inline">{copied === "yes" ? "Copied" : "Copy"}</span>
        </Button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {copied === "yes" ? "Link copied" : copied === "failed" ? "Couldn't copy automatically. The link is selected; copy it with your keyboard." : ""}
      </span>
    </div>
  );
}
