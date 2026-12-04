import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Brand } from "@/components/brand";
import { usePageTitle } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFound,
});

/** After client-side navigation, move focus to the new page's heading so screen readers announce it. */
function useFocusOnNavigate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      const target = document.querySelector<HTMLElement>("main h1") ?? document.getElementById("main");
      if (!target) return;
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: false });
    }, 50);
    return () => clearTimeout(t);
  }, [pathname]);
}

function Root() {
  useFocusOnNavigate();
  return (
    <>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:outline-2 focus:outline-ring"
      >
        Skip to content
      </a>
      <Outlet />
      <Toaster position="bottom-right" />
    </>
  );
}

function NotFound() {
  usePageTitle("Page not found");
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-6">
      <Brand />
      <main id="main" className="grid gap-3">
        <h1 className="text-2xl font-semibold">Page not found</h1>
        <p className="text-muted-foreground">This page doesn't exist. If you followed a test or invitation link, open the full link from your email.</p>
        <Button asChild className="w-fit">
          <Link to="/">Go to the start page</Link>
        </Button>
      </main>
    </div>
  );
}
