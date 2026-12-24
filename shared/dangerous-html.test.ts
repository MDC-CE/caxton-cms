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

  it.each([
    ["slash-separated handler", "<svg/onload=alert(1)>"],
    ["quote-adjacent handler", '<img src="x"onerror=alert(1)>'],
    ["uppercase handler", "<IMG SRC=x OnError=alert(1)>"],
    ["decimal entity scheme", '<a href="java&#115;cript:alert(1)">x</a>'],
    ["hex entity scheme", '<a href="&#x6A;avascript:alert(1)">x</a>'],
    ["named entity colon", '<a href="javascript&colon;alert(1)">x</a>'],
    ["tab inside scheme", '<a href="jav&#9;ascript:alert(1)">x</a>'],
    ["vbscript", '<a href="vbscript:msgbox(1)">x</a>'],
    ["data html", '<iframe src="data:text/html;base64,PHNjcmlwdD4="></iframe>'],
    ["srcdoc", '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>'],
    ["nested script split", "<scr<script>x</script>ipt>alert(1)</script>"],
    ["style tag", '<style>@import "//evil.example/x.css";</style>'],
    ["base tag", '<base href="//evil.example/">'],
    ["form", '<form action="//evil.example"><button>Go</button></form>'],
    ["object", '<object data="//evil.example/x.swf"></object>'],
  ])("neutralizes %s", (_label, dirty) => {
    const clean = sanitizeHtmlForDisplay(dirty).toLowerCase();
    expect(clean).not.toMatch(/[\s/"']on[a-z]+\s*=/);
    expect(clean).not.toMatch(/<\s*(script|style|base|form|object)\b/);
    expect(clean).not.toContain("srcdoc");
    expect(clean).not.toMatch(/(href|src)="(javascript|vbscript|data:text)/);
    expect(clean).not.toMatch(/java(&#|&colon|script)/);
  });

  it("keeps the markup section titles use", () => {
    const safe =
      '<span class="text-primary">Start</span> <strong>today</strong><br />' +
      '<a href="https://www.mdc.edu/ce" target="_blank" rel="noopener">CE</a>' +
      '<img src="https://storage.googleapis.com/x.webp" alt="A &amp; B">' +
      '<iframe src="https://www.youtube.com/embed/x" allowfullscreen></iframe>';
    expect(sanitizeHtmlForDisplay(safe)).toBe(safe);
    expect(sanitizeHtmlForDisplay("Plain title")).toBe("Plain title");
    expect(sanitizeHtmlForDisplay('<img src="data:image/png;base64,iVBOR">')).toBe('<img src="data:image/png;base64,iVBOR">');
  });
});

describe("findDangerousHtml with encoded schemes", () => {
  it("rejects entity-encoded javascript: urls at write time", () => {
    expect(findDangerousHtml('<a href="java&#115;cript:alert(1)">x</a>').ok).toBe(false);
    expect(findDangerousHtml('<a href="javascript&colon;alert(1)">x</a>').ok).toBe(false);
    expect(findDangerousHtml("Q&amp;A for new students").ok).toBe(true);
  });
});
