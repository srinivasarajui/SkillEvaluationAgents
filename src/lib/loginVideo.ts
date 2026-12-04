/** The optional video on the sign-in page, set by the LOGIN_VIDEO_URL var. */
export type LoginVideo = { kind: "youtube"; id: string } | { kind: "file"; src: string };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * Accepts a YouTube link (watch, youtu.be, shorts, embed) or a video file URL: a same-origin path
 * ("/media/login.mp4") or an https URL. Anything else is ignored, so a bad value never breaks sign-in.
 */
export function parseLoginVideo(raw: string | undefined): LoginVideo | null {
  const value = raw?.trim();
  if (!value) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return { kind: "file", src: value };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^(www\.|m\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") id = parts[1] ?? null;
  } else {
    return { kind: "file", src: url.toString() };
  }
  return id && YT_ID.test(id) ? { kind: "youtube", id } : null;
}
