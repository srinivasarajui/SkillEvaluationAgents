import { queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, ApiError, unwrap } from "./api";

export type Me = InferResponseType<typeof api.me.$get, 200>;
export type Permission = Me["permissions"][number];

/** The signed-in user, or null when nobody is signed in. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async (): Promise<Me | null> => {
    try {
      return await unwrap(api.me.$get());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  },
  staleTime: 60_000,
});

export const signInOptionsQuery = queryOptions({
  queryKey: ["sign-in-options"],
  queryFn: () => unwrap(api["sign-in-options"].$get()),
  staleTime: 5 * 60_000,
});

const admin = api.admin;

export const topicsQuery = queryOptions({ queryKey: ["topics"], queryFn: () => unwrap(admin.topics.$get()) });
export type TopicTree = Awaited<ReturnType<NonNullable<typeof topicsQuery.queryFn>>>["topics"];
export type Topic = TopicTree[number];

export interface QuestionFilters {
  topic_id?: string;
  subtopic_id?: string;
  type?: string;
  status?: string;
  source?: string;
}
export const questionsQuery = (f: QuestionFilters) =>
  queryOptions({
    queryKey: ["questions", f],
    queryFn: () => unwrap(admin.questions.$get({ query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })),
  });
export type Question = InferResponseType<typeof admin.questions.$get, 200>["questions"][number];

export const testsQuery = queryOptions({ queryKey: ["tests"], queryFn: () => unwrap(admin.tests.$get()) });
export const testQuery = (id: string) => queryOptions({ queryKey: ["tests", id], queryFn: () => unwrap(admin.tests[":id"].$get({ param: { id } })) });
export type TestDetail = InferResponseType<(typeof admin.tests)[":id"]["$get"], 200>["test"];
export const testSessionsQuery = (id: string) =>
  queryOptions({ queryKey: ["tests", id, "sessions"], queryFn: () => unwrap(admin.tests[":id"].sessions.$get({ param: { id } })) });

export const sessionQuery = (id: string) =>
  queryOptions({ queryKey: ["sessions", id], queryFn: () => unwrap(admin.sessions[":id"].$get({ param: { id } })) });
export type SessionDetail = InferResponseType<(typeof admin.sessions)[":id"]["$get"], 200>;

export const dashboardQuery = queryOptions({ queryKey: ["dashboard"], queryFn: () => unwrap(admin.dashboard.$get()) });
export type Dashboard = InferResponseType<typeof admin.dashboard.$get, 200>;
export const llmConfigQuery = queryOptions({ queryKey: ["config", "llm"], queryFn: () => unwrap(admin.config.llm.$get()), staleTime: 5 * 60_000 });

export const usersQuery = (f: { kind?: "staff" | "participant"; q?: string }) =>
  queryOptions({ queryKey: ["users", f], queryFn: () => unwrap(admin.users.$get({ query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })) });
export type User = InferResponseType<typeof admin.users.$get, 200>["users"][number];

export const rolesQuery = queryOptions({ queryKey: ["roles"], queryFn: () => unwrap(admin.roles.$get()) });
export type Role = InferResponseType<typeof admin.roles.$get, 200>["roles"][number];
export const permissionsQuery = queryOptions({ queryKey: ["permissions"], queryFn: () => unwrap(admin.permissions.$get()), staleTime: Infinity });
export type PermissionInfo = InferResponseType<typeof admin.permissions.$get, 200>["permissions"][number];

export const invitationsQuery = (f: { kind?: "staff" | "participant"; state?: "pending" | "accepted" | "revoked" | "expired" | "all" }) =>
  queryOptions({ queryKey: ["invitations", f], queryFn: () => unwrap(admin.invitations.$get({ query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })) });
export type AccountInvitation = InferResponseType<typeof admin.invitations.$get, 200>["invitations"][number];

export const peopleQuery = (q: string) =>
  queryOptions({ queryKey: ["people", q], queryFn: () => unwrap(admin.people.$get({ query: q ? { q } : {} })) });

export const mySessionsQuery = queryOptions({ queryKey: ["me", "sessions"], queryFn: () => unwrap(api.me.sessions.$get()) });
export type MySession = InferResponseType<typeof api.me.sessions.$get, 200>["sessions"][number];

export const cohortsQuery = queryOptions({ queryKey: ["cohorts"], queryFn: () => unwrap(admin.cohorts.$get()) });
export type Cohort = InferResponseType<typeof admin.cohorts.$get, 200>["cohorts"][number];
export const teamsQuery = queryOptions({ queryKey: ["teams"], queryFn: () => unwrap(admin.teams.$get()) });
export type Team = InferResponseType<typeof admin.teams.$get, 200>["teams"][number];
