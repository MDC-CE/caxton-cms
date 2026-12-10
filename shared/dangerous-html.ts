/**
 * Detect dangerous HTML patterns (write gate) and strip them for display
 * (defense in depth before dangerouslySetInnerHTML). No new dependencies —
 * regex allowlist / strip only.
 */

export const DANGEROUS_HTML_CODE = "dangerous_html_rejected";

/** Staff-facing copy when a save is rejected. */
export const DANGEROUS_HTML_STAFF_MESSAGE =
  "This HTML is not allowed because it can run code in the visitor's browser. Remove scripts or event handlers and try again.";

export type DangerousHtmlOk = { ok: true };
export type DangerousHtmlHit = {
  ok: false;
  reason: string;
  match: string;
  path?: string;
};
export type DangerousHtmlResult = DangerousHtmlOk | DangerousHtmlHit;

const SCRIPT_TAG = /<\s*script\b/i;
const EVENT_HANDLER = /\bon[a-z]+\s*=/i;
const JS_PROTOCOL = /(?:^|[\s"'=]|\\["'])javascript\s*:/i;
const DATA_HTML = /data\s*:\s*text\s*\/\s*html/i;
const DANGEROUS_EMBED = /<\s*(iframe|object|embed|form)\b/i;
/** eval/atob often appear inside injected event-handler payloads. */
const EVAL_OR_ATOB = /\b(?:eval|atob)\s*\(/i;

type Pattern = { re: RegExp; reason: string };

const PATTERNS: Pattern[] = [
  { re: SCRIPT_TAG, reason: "script_tag" },
  { re: EVENT_HANDLER, reason: "event_handler" },
  { re: JS_PROTOCOL, reason: "javascript_url" },
  { re: DATA_HTML, reason: "data_html_url" },
  { re: DANGEROUS_EMBED, reason: "dangerous_embed" },
  { re: EVAL_OR_ATOB, reason: "eval_or_atob" },
];

function clipMatch(s: string, max = 80): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * Scan one string for XSS-relevant patterns from the incident class
 * (`<script`, `onerror=`, `javascript:`, `data:text/html`, `eval(`/`atob(`).
 */
export function findDangerousHtml(html: string): DangerousHtmlResult {
  if (!html || typeof html !== "string") return { ok: true };
  // Plain copy without markup / URL schemes is never gated.
  const looksHtml = html.includes("<") || /javascript\s*:/i.test(html) || DATA_HTML.test(html);
  if (!looksHtml && !EVAL_OR_ATOB.test(html)) return { ok: true };

  for (const { re, reason } of PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(html);
    if (m) {
      return { ok: false, reason, match: clipMatch(m[0]) };
    }
  }
  return { ok: true };
}

function collectStrings(
  value: unknown,
  path: string,
  out: Array<{ path: string; value: string }>,
  depth = 0,
): void {
  if (depth > 12 || value == null) return;
  if (typeof value === "string") {
    out.push({ path, value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectStrings(v, `${path}[${i}]`, out, depth + 1));
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      collectStrings(v, path ? `${path}.${k}` : k, out, depth + 1);
    }
  }
}

/** Walk any JSON-like tree (section props, ops) and return the first dangerous string. */
export function findDangerousHtmlInTree(
  value: unknown,
  basePath = "",
): DangerousHtmlResult {
  const strings: Array<{ path: string; value: string }> = [];
  collectStrings(value, basePath, strings);
  for (const { path, value: s } of strings) {
    const hit = findDangerousHtml(s);
    if (!hit.ok) return { ...hit, path: path || undefined };
  }
  return { ok: true };
}

/**
 * Scan content-edit operations (update_field / update_section / …) before write.
 */
export function findDangerousHtmlInOperations(operations: unknown[]): DangerousHtmlResult {
  if (!Array.isArray(operations)) return { ok: true };
  for (let i = 0; i < operations.length; i++) {
    const hit = findDangerousHtmlInTree(operations[i], `operations[${i}]`);
    if (!hit.ok) return hit;
  }
  return { ok: true };
}

/**
 * Strip executable HTML for visitor render. Prefer rejecting at write; this is
 * defense in depth so existing bad YAML cannot run in the browser.
 */
export function sanitizeHtmlForDisplay(html: string): string {
  if (!html || typeof html !== "string") return "";
  let out = html;

  // Executable / metadata tags (write gate still rejects iframe/object/embed/form).
  // Display keeps existing embeds so legacy HTTPS iframes are not blanked on render.
  out = out.replace(
    /<\s*(script|link|meta)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  out = out.replace(/<\s*(script|link|meta)\b[^>]*\/?\s*>/gi, "");

  // Event handlers: onerror=, onclick=, …
  out = out.replace(/\s+on[a-z]+\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/gi, "");

  // javascript: / data:text/html in common URL attrs
  out = out.replace(
    /\b(href|src|xlink:href|action|formaction)\s*=\s*(["'])\s*(?:javascript\s*:|data\s*:\s*text\s*\/\s*html)[^"']*\2/gi,
    '$1=$2#$2',
  );
  out = out.replace(
    /\b(href|src|xlink:href|action|formaction)\s*=\s*(?:javascript\s*:|data\s*:\s*text\s*\/\s*html)[^\s>]*/gi,
    "$1=#",
  );

  return out;
}
