import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

// Values here never come from page content: generated CSS and JSON with `<` escaped.
const ALLOWED_RAW_HTML = [
  { file: "client/src/components/ui/chart.tsx", expr: /^Object\.entries\(THEMES\)/ },
  { file: "client/src/pages/PagePreviewPage.tsx", expr: /^JSON\.stringify\(/ },
  // Static icon SVG constants keyed by update kind (no content-driven HTML).
  { file: "client/src/components/content/ContentUpdateTimeline.tsx", expr: /^KIND_ICON_SVG\[/ },
];

function listTsx(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsx(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function scannedFiles(): string[] {
  const siteRegistries = fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("site_"))
    .map((e) => path.join(ROOT, e.name, "component-registry"));
  return [path.join(ROOT, "client/src"), path.join(ROOT, "shared"), ...siteRegistries].flatMap(listTsx);
}

function unsanitizedSpots(): string[] {
  const spots: string[] = [];
  for (const full of scannedFiles()) {
    const src = fs.readFileSync(full, "utf8");
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    const checks: Array<[RegExp, (expr: string) => boolean]> = [
      [/dangerouslySetInnerHTML=\{\s*(?:\{\s*__html:\s*)?/g, (expr) => expr.startsWith("sanitizeHtmlForDisplay(")],
      [/\.innerHTML\s*=\s*/g, (expr) => expr.startsWith("sanitizeHtmlForDisplay(") || /^['"`]</.test(expr)],
    ];
    for (const [pattern, isSafe] of checks) {
      for (const match of src.matchAll(pattern)) {
        const expr = src.slice(match.index! + match[0].length, match.index! + match[0].length + 120).trimStart();
        if (isSafe(expr)) continue;
        if (ALLOWED_RAW_HTML.some((a) => a.file === rel && a.expr.test(expr))) continue;
        const line = src.slice(0, match.index).split("\n").length;
        spots.push(`${rel}:${line}`);
      }
    }
  }
  return spots;
}

describe("raw HTML rendering", () => {
  it("passes every content-driven dangerouslySetInnerHTML / innerHTML through sanitizeHtmlForDisplay", () => {
    expect(unsanitizedSpots()).toEqual([]);
  });
});
