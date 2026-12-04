import type { Me, Permission } from "./queries";

export const can = (me: Pick<Me, "permissions"> | null | undefined, ...anyOf: Permission[]) =>
  !!me && anyOf.some((p) => me.permissions.includes(p));
