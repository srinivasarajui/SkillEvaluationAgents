import { queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, unwrap } from "@/lib/api";
import { isActiveBuild } from "./model";

const bank = api.admin.bank;

/** Builds list; polls every 2 s while any build is running. */
export const buildsQuery = queryOptions({
  queryKey: ["bank", "builds"],
  queryFn: () => unwrap(bank.builds.$get()),
  refetchInterval: (q) => (q.state.data?.builds.some((b) => isActiveBuild(b.status)) ? 2000 : false),
});
export type Build = InferResponseType<typeof bank.builds.$get, 200>["builds"][number];

export const buildQuery = (id: string) =>
  queryOptions({
    queryKey: ["bank", "builds", id],
    queryFn: () => unwrap(bank.builds[":id"].$get({ param: { id } })),
    refetchInterval: (q) => (q.state.data && isActiveBuild(q.state.data.build.status) ? 2000 : false),
  });

export interface DraftFilters {
  build_id?: string;
  topic_id?: string;
  type?: string;
  difficulty?: string;
  status?: string;
  signal?: string;
}

export const draftsQuery = (f: DraftFilters) =>
  queryOptions({
    queryKey: ["bank", "drafts", f],
    queryFn: () => unwrap(bank.drafts.$get({ query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as never })),
  });
export type Draft = InferResponseType<typeof bank.drafts.$get, 200>["questions"][number];

export const coverageQuery = (f: { test_id?: string; topic_id?: string }) =>
  queryOptions({
    queryKey: ["bank", "coverage", f],
    queryFn: () => unwrap(bank.coverage.$get({ query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) })),
    enabled: !!(f.test_id || f.topic_id),
  });
export type Coverage = InferResponseType<typeof bank.coverage.$get, 200>["coverage"];

export const proposalsQuery = (status: string) =>
  queryOptions({
    queryKey: ["bank", "proposals", status],
    queryFn: () => unwrap(bank.proposals.$get({ query: { status: status as "pending" } })),
  });
export type Proposal = InferResponseType<typeof bank.proposals.$get, 200>["proposals"][number];
