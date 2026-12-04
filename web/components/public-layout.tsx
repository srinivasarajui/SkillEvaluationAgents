import type * as React from "react";
import { Brand } from "@/components/brand";
import { cn } from "@/lib/utils";

/** Centered single-column layout for sign-in and invitation pages. */
export function PublicLayout({ children, className, wide }: { children: React.ReactNode; className?: string; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="mx-auto w-full max-w-5xl px-4 py-5 sm:px-6">
        <Brand />
      </header>
      <main id="main" tabIndex={-1} className={cn("mx-auto w-full flex-1 px-4 pb-16 outline-none sm:px-6", wide ? "max-w-3xl" : "max-w-md", className)}>
        {children}
      </main>
    </div>
  );
}
