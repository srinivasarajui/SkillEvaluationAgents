// Shared helpers for the admin console and the test page.
export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Minimal, safe Markdown: fenced code blocks, inline code, paragraphs. Input is escaped first. */
export function md(text) {
  const parts = String(text ?? "").split(/```[\w+-]*\n?/);
  return parts
    .map((p, i) => (i % 2 ? `<pre><code>${esc(p.replace(/\n$/, ""))}</code></pre>` : esc(p).replace(/`([^`]+)`/g, "<code>$1</code>").split(/\n{2,}/).map((x) => (x.trim() ? `<p>${x.replace(/\n/g, "<br>")}</p>` : "")).join("")))
    .join("");
}

export function toast(msg, ms = 3500) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

export const TYPE_LABELS = { mcq_single: "Multiple choice", mcq_multi: "Multiple answers", text: "Written answer", coding: "Coding", matching: "Matching", ordering: "Ordering" };
export const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
