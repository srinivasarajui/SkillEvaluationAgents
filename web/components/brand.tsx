import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

export const PRODUCT_NAME = "Ardhamaindha?";
export const COMPANY_NAME = "Vasista";

/** "Ardhamaindha? by Vasista". The question mark is part of the name. */
export function Brand({ className, to = "/" }: { className?: string; to?: string }) {
  return (
    <Link to={to} className={cn("inline-flex flex-col leading-none rounded-sm", className)} aria-label={`${PRODUCT_NAME} by ${COMPANY_NAME}, home`}>
      <span className="font-brand text-base font-semibold tracking-tight">{PRODUCT_NAME}</span>
      <span className="mt-0.5 text-xs text-muted-foreground">by {COMPANY_NAME}</span>
    </Link>
  );
}
