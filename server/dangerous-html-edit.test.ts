import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DANGEROUS_HTML_CODE } from "@shared/dangerous-html";
import { editContent } from "./content-editor";
import { ContentIndex } from "./content-index";
import { resetRegistry } from "./content-types";

const ORIGINAL_CWD = process.cwd();
let tempDir: string;
let contentRoot: string;

function writePageSite() {
  fs.mkdirSync(path.join(contentRoot, "pages", "home"), { recursive: true });
  fs.writeFileSync(
    path.join(contentRoot, "content-types.yml"),
    `page:
  directory: pages
  field_mapping:
    title: title
    _slug: slug
    _locale: locale
  url_pattern:
    en: /en/:slug
`,
    "utf-8",
  );
  fs.writeFileSync(path.join(contentRoot, "pages", "home", "_common.yml"), "title: Home\nslug: home\n", "utf-8");
  fs.writeFileSync(
    path.join(contentRoot, "pages", "home", "en.yml"),
    `meta:
  page_title: Home
  description: Home page for tests.
sections:
  - type: two_column
    section_id: col-1
    html_content: "<p>Safe</p>"
`,
    "utf-8",
  );
}

describe("editContent: dangerous HTML gate", () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dangerous-html-"));
    contentRoot = path.join(tempDir, "site_test");
    fs.mkdirSync(contentRoot, { recursive: true });
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(ORIGINAL_CWD);
    resetRegistry(contentRoot);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects onerror=eval(atob(...)) and does not write the file", async () => {
    writePageSite();
    resetRegistry(contentRoot);
    const before = fs.readFileSync(path.join(contentRoot, "pages", "home", "en.yml"), "utf-8");
    const result = await editContent({
      contentType: "page",
      slug: "home",
      locale: "en",
      operations: [
        {
          action: "update_field",
          path: "sections.0.html_content",
          value: '<img src=x onerror="eval(atob(\'YWxlcnQoMSk=\'))">',
        },
      ],
      contentRoot,
      ci: new ContentIndex(contentRoot),
    });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe(DANGEROUS_HTML_CODE);
    expect(result.error).toMatch(/not allowed/i);
    expect(fs.readFileSync(path.join(contentRoot, "pages", "home", "en.yml"), "utf-8")).toBe(before);
  });
});
