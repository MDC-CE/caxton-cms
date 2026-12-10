import { describe, expect, it } from "vitest";
import {
  DANGEROUS_HTML_CODE,
  findDangerousHtml,
  findDangerousHtmlInOperations,
  findDangerousHtmlInTree,
  sanitizeHtmlForDisplay,
} from "./dangerous-html";

describe("findDangerousHtml", () => {
  it("allows safe rich text", () => {
    expect(
      findDangerousHtml('<p>Hello <a href="https://example.com">link</a></p>'),
    ).toEqual({ ok: true });
    expect(findDangerousHtml("Plain text with no markup")).toEqual({ ok: true });
  });

  it("rejects incident-style onerror + eval(atob(...))", () => {
    const hit = findDangerousHtml(
      '<img src=x onerror="eval(atob(\'YWxlcnQoMSk=\'))">',
    );
    expect(hit.ok).toBe(false);
    if (!hit.ok) {
      expect(hit.reason).toBe("event_handler");
      expect(hit.match.toLowerCase()).toContain("onerror");
    }
  });

  it("rejects script tags and javascript: urls", () => {
    expect(findDangerousHtml('<script>alert(1)</script>').ok).toBe(false);
    expect(findDangerousHtml('<a href="javascript:alert(1)">x</a>').ok).toBe(false);
    expect(findDangerousHtml("javascript:alert(1)").ok).toBe(false);
  });

  it("rejects data:text/html and embeds", () => {
    expect(findDangerousHtml('<a href="data:text/html,<script>x</script>">').ok).toBe(false);
    expect(findDangerousHtml('<iframe src="https://evil"></iframe>').ok).toBe(false);
  });
});

describe("findDangerousHtmlInTree / operations", () => {
  it("finds nested section html_content", () => {
    const hit = findDangerousHtmlInTree({
      sections: [{ type: "two_column", html_content: '<img onerror="eval(1)">' }],
    });
    expect(hit.ok).toBe(false);
    if (!hit.ok) {
      expect(hit.path).toContain("html_content");
      expect(hit.reason).toBe("event_handler");
    }
  });

  it("scans edit operations", () => {
    const hit = findDangerousHtmlInOperations([
      {
        action: "update_field",
        path: "sections.0.html_content",
        value: '<p onload="eval(atob(\'eA==\'))">x</p>',
      },
    ]);
    expect(hit.ok).toBe(false);
    if (!hit.ok) expect(hit.path).toContain("operations[0]");
  });

  it("exports stable reject code", () => {
    expect(DANGEROUS_HTML_CODE).toBe("dangerous_html_rejected");
  });
});

describe("sanitizeHtmlForDisplay", () => {
  it("strips script, handlers, and javascript urls but keeps safe markup", () => {
    const dirty =
      '<p>Hi</p><img src=x onerror="eval(atob(\'YQ==\'))"><script>evil()</script>' +
      '<a href="javascript:alert(1)">go</a>';
    const clean = sanitizeHtmlForDisplay(dirty);
    expect(clean).toContain("<p>Hi</p>");
    expect(clean.toLowerCase()).not.toContain("onerror");
    expect(clean.toLowerCase()).not.toContain("<script");
    expect(clean.toLowerCase()).not.toContain("javascript:");
  });
});
