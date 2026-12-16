import { describe, expect, it } from "vitest";

const builder = require("../../src/card/builder.js");
const { normalizeToolUseDisplay } = require("../../src/card/tool-use-display.js");

function titles(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (node.tag === "div" && node.text?.tag === "lark_md") return [node];
  return Object.values(node).flatMap(titles);
}

describe("OpenClaw tool icons", () => {
  it.each([
    ["read", "📖"], ["exec", "🛠️"], ["web_search", "🔎"],
    ["web_fetch", "🌐"], ["message", "✉️"], ["cron", "🕒"],
    ["edit", "📝"], ["write", "✍️"], ["custom_xyz", "🧩"],
  ])("shows one icon for %s during progress and on completion", (toolName, icon) => {
    for (const status of ["running", "ok", "error"]) {
      const { steps } = normalizeToolUseDisplay({
        traceSteps: [{
          toolName, status,
          params: { path: "/example/hidden/note.txt" },
          result: "sample-hidden-output",
        }],
      });
      const cards = [
        builder.buildStreamingPreAnswerCard({ steps, elapsedMs: 100 }),
        builder.buildCardContent("complete", { text: "done", toolUseSteps: steps, showToolUse: true }),
      ];
      for (const card of cards) {
        const rows = titles(card).filter(row => row.text.content.includes(steps[0].title));
        expect(rows).toHaveLength(1);
        expect(rows[0].text.content.startsWith(icon + " ")).toBe(true);
        expect(rows[0].text.content.split(icon)).toHaveLength(2);
        expect(rows[0].icon).toBeUndefined();
        expect(JSON.stringify(card)).not.toMatch(/sample-hidden-output|example\/hidden/);
      }
    }
  });

  it("keeps the native icon for steps without a host icon", () => {
    const steps = [{ title: "Legacy", iconToken: "setting-inter_outlined", status: "ok" }];
    const card = builder.buildStreamingPreAnswerCard({ steps });
    const row = titles(card).find(r => r.text.content.includes("Legacy"));
    expect(row.icon.token).toBe(steps[0].iconToken);
  });

  it("hides the icon with the tool step", () => {
    const { steps } = normalizeToolUseDisplay({ traceSteps: [{ toolName: "read", status: "ok" }] });
    const card = builder.buildCardContent("complete", { text: "done", toolUseSteps: steps, showToolUse: false });
    expect(JSON.stringify(card)).not.toContain("📖");
    expect(titles(card).filter(row => row.text.content.includes(steps[0].title))).toHaveLength(0);
  });
});
