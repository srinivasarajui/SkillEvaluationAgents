import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorState, LoadingState } from "@/components/states";
import { ApiError } from "@/lib/api";
import { handleUnauthorized } from "@/lib/session-expiry";
import { routeTree } from "./routeTree.gen";
import "./styles/app.css";

// Links handed out before this app existed: /take.html#<token>, /admin.html, /my-tests.
const legacy: Record<string, string> = { "/take.html": "/take", "/admin.html": "/admin", "/my-tests": "/me", "/index.html": "/" };
if (legacy[window.location.pathname]) {
  window.history.replaceState(null, "", `${legacy[window.location.pathname]}${window.location.search}${window.location.hash}`);
}

// A 401 in the console or My tests means the session ended: go to sign-in instead of a dead-end error.
const onError = (error: unknown) =>
  void handleUnauthorized(error, { queryClient, navigate: (to) => router.navigate(to), location: window.location });

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      // Don't retry what won't change (4xx); retry network and server errors twice.
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  defaultPendingComponent: () => (
    <div className="p-6">
      <LoadingState />
    </div>
  ),
  defaultErrorComponent: ({ error, reset }) => (
    <div className="p-6">
      <ErrorState error={error} onRetry={reset} />
    </div>
  ),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
