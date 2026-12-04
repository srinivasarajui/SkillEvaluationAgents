import { hc } from "hono/client";
import type { AppType } from "../../src/index";

/** Typed API client: request and response types come straight from the Hono routes (src/routes). */
export const client = hc<AppType>("/");
export const api = client.api;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** 422 bodies read "field: message; other.field: message". */
  fieldErrors(): Record<string, string> {
    if (this.status !== 422) return {};
    const out: Record<string, string> = {};
    for (const part of this.message.split("; ")) {
      const i = part.indexOf(": ");
      if (i > 0) out[part.slice(0, i)] = part.slice(i + 2);
    }
    return out;
  }
}

export const OFFLINE_MESSAGE = "We can't reach the server. Check your connection and try again.";

export async function errorFrom(res: Response): Promise<ApiError> {
  let body: { error?: string; message?: string; code?: string } | null = null;
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* not JSON */
  }
  const message = body?.error ?? body?.message ?? (res.status >= 500 ? "Something went wrong on our side. Please try again." : `Request failed (${res.status})`);
  return new ApiError(res.status, message, body?.code);
}

type JsonOf<R> = R extends { json(): Promise<infer T> } ? T : never;

/** Await a typed client call: the JSON body on success (2xx), an ApiError otherwise. 204 gives null. */
export async function unwrap<R extends Response | { ok: boolean; status: number; json(): Promise<unknown> }>(call: Promise<R> | (() => Promise<R>)): Promise<JsonOf<R>> {
  let res: R;
  try {
    res = await (typeof call === "function" ? call() : call);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  if (!res.ok) throw await errorFrom(res as unknown as Response);
  if (res.status === 204) return null as JsonOf<R>;
  return (await res.json()) as JsonOf<R>;
}

/** Plain JSON request for endpoints outside the typed client (Better Auth at /api/auth/*). */
export async function requestJson<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  if (!res.ok) throw await errorFrom(res);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");
