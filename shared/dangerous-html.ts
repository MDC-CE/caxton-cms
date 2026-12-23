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
  const looksHtml =
    html.includes("<") || html.includes("&") || /javascript\s*:/i.test(html) || DATA_HTML.test(html);
  if (!looksHtml && !EVAL_OR_ATOB.test(html)) return { ok: true };

  for (const { re, reason } of PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(html);
    if (m) {
      return { ok: false, reason, match: clipMatch(m[0]) };
    }
  }
  if (html.includes("&")) {
    const decoded = decodeHtmlEntities(html).replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
    const m = /(?:javascript|vbscript)\s*:/i.exec(decoded);
    if (m) return { ok: false, reason: "javascript_url", match: clipMatch(m[0]) };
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
export function sanitizeHtmlForDisplay(html: string | null | undefined): string {
  if (!html || typeof html !== "string") return "";
  let out = html;
  // Removing one tag can join the pieces of another (`<scr<script>…</script>ipt>`).
  for (let pass = 0; pass < 5; pass++) {
    const next = sanitizePass(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Tags dropped together with everything inside them. */
const DROP_WITH_CONTENT = /<\s*(script|style|template|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
/** Tags dropped on their own (content stays). Legacy HTTPS iframes are kept on render. */
const DROP_TAG =
  /<\s*\/?\s*(script|style|template|noscript|link|meta|base|object|embed|applet|form|frame|frameset)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
/** An opening tag, quote-aware so `>` inside an attribute value does not end it. */
const OPEN_TAG = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
/** One attribute: browsers also split attributes on `/` (`<svg/onload=…>`). */
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const URL_ATTRIBUTES = new Set([
  "href", "src", "xlink:href", "action", "formaction", "background", "poster", "data", "lowsrc", "dynsrc",
]);
const DROP_ATTRIBUTES = new Set(["srcdoc", "formaction"]);
const SAFE_DATA_IMAGE = /^data:image\/(?:png|gif|jpe?g|webp|avif);/;

function sanitizePass(html: string): string {
  return html
    .replace(DROP_WITH_CONTENT, "")
    .replace(DROP_TAG, "")
    .replace(OPEN_TAG, (_whole, name: string, rawAttrs: string) => {
      const selfClosing = /\/\s*$/.test(rawAttrs);
      const kept: string[] = [];
      for (const m of rawAttrs.matchAll(ATTRIBUTE)) {
        const attr = m[1].toLowerCase();
        if (attr.startsWith("on") || DROP_ATTRIBUTES.has(attr)) continue;
        const value = m[2] ?? m[3] ?? m[4];
        if (value === undefined) {
          kept.push(m[1]);
          continue;
        }
        const safe = URL_ATTRIBUTES.has(attr) && isDangerousUrl(value) ? "#" : value;
        kept.push(`${m[1]}="${safe.replace(/"/g, "&quot;")}"`);
      }
      return `<${name}${kept.length ? ` ${kept.join(" ")}` : ""}${selfClosing ? " /" : ""}>`;
    });
}

/** Browsers decode entities and ignore whitespace/control characters inside the scheme. */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_m, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&(colon|tab|newline|lpar|rpar|sol|amp);/gi, (_m, n: string) =>
      ({ colon: ":", tab: "\t", newline: "\n", lpar: "(", rpar: ")", sol: "/", amp: "&" })[n.toLowerCase()] ?? "",
    );
}

function safeFromCodePoint(code: number): string {
  try {
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  } catch {
    return "";
  }
}

function isDangerousUrl(value: string): boolean {
  const normalized = decodeHtmlEntities(value).replace(/[\u0000-\u0020\u007f-\u009f]/g, "").toLowerCase();
  if (normalized.startsWith("javascript:") || normalized.startsWith("vbscript:")) return true;
  return normalized.startsWith("data:") && !SAFE_DATA_IMAGE.test(normalized);
}
