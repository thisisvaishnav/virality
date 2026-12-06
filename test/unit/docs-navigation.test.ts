import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkDocLinks, lintRepository } from "../../scripts/lint.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("docs navigation and judgement standards", () => {
  it("keeps AGENTS.md under 35 lines with required context pointers and valid doc links", () => {
    const content = readFileSync(join(REPO_ROOT, "AGENTS.md"), "utf8");
    const lines = content.trimEnd().split(/\r?\n/);

    expect(lines.length).toBeLessThan(35);

    const requiredPointers = [
      "GLOSSARY.md",
      "docs/adr/",
      "CODING_STANDARDS.md",
      ".agent/specs/virality_product_spec.md",
      "src/server/app.ts",
      "src/server/db/pg-schema.ts",
      "/api/dev/outbox",
      "implementer",
      "merger",
      "code-reviewer",
      ".handoff/"
    ];
    for (const pointer of requiredPointers) {
      expect(content).toContain(pointer);
    }

    expect(checkDocLinks(REPO_ROOT, "AGENTS.md", content)).toEqual([]);
  });

  it("keeps CODING_STANDARDS.md under 50 lines with judgement-only rules and valid doc links", () => {
    const content = readFileSync(join(REPO_ROOT, "CODING_STANDARDS.md"), "utf8");
    const lines = content.trimEnd().split(/\r?\n/);

    expect(lines.length).toBeLessThan(50);

    const requiredTopics = [
      "runPgTransaction",
      "GLOSSARY.md",
      "Owner",
      "Member",
      "AnalyticsService.track"
    ];
    for (const topic of requiredTopics) {
      expect(content).toContain(topic);
    }

    expect(checkDocLinks(REPO_ROOT, "CODING_STANDARDS.md", content)).toEqual([]);
  });

  it("fails with valid-doc-links when broken relative paths are injected into test copies", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "virality-doc-links-"));
    try {
      mkdirSync(join(tempRoot, "src/server/db"), { recursive: true });
      mkdirSync(join(tempRoot, "src/server/routes"), { recursive: true });
      mkdirSync(join(tempRoot, "src/server/services"), { recursive: true });
      mkdirSync(join(tempRoot, "src/shared"), { recursive: true });
      mkdirSync(join(tempRoot, "docs/adr"), { recursive: true });
      writeFileSync(join(tempRoot, "GLOSSARY.md"), "# Glossary\n", "utf8");
      writeFileSync(
        join(tempRoot, "docs/adr/0001-owner-anchored-seats.md"),
        "# ADR\n",
        "utf8"
      );
      writeFileSync(join(tempRoot, "src/server/app.ts"), "", "utf8");
      writeFileSync(join(tempRoot, "src/server/db/pg-schema.ts"), "", "utf8");
      writeFileSync(join(tempRoot, "src/server/db/pg-client.ts"), "", "utf8");
      writeFileSync(join(tempRoot, "src/server/routes/middleware.ts"), "", "utf8");
      writeFileSync(join(tempRoot, "src/server/services/analytics.ts"), "", "utf8");
      writeFileSync(join(tempRoot, "src/shared/types.ts"), "", "utf8");

      const agentsCopy = `${readFileSync(join(REPO_ROOT, "AGENTS.md"), "utf8")}\n- Broken: \`src/does-not-exist.ts\`\n`;
      const standardsCopy = `${readFileSync(join(REPO_ROOT, "CODING_STANDARDS.md"), "utf8")}\n- Broken: [missing](src/does-not-exist.ts)\n`;

      writeFileSync(join(tempRoot, "AGENTS.md"), agentsCopy, "utf8");
      writeFileSync(join(tempRoot, "CODING_STANDARDS.md"), standardsCopy, "utf8");

      const violations = lintRepository(tempRoot);
      expect(violations).toHaveLength(2);
      expect(violations.map((v) => ({ rule: v.rule, file: v.file }))).toEqual([
        { rule: "valid-doc-links", file: "AGENTS.md" },
        { rule: "valid-doc-links", file: "CODING_STANDARDS.md" }
      ]);
      expect(violations[0]?.message).toContain("src/does-not-exist.ts");
      expect(violations[1]?.message).toContain("src/does-not-exist.ts");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("still verifies .agent/ paths when .agent directory exists locally", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "virality-agent-dir-"));
    try {
      mkdirSync(join(tempRoot, ".agent/specs"), { recursive: true });
      const violations = checkDocLinks(
        tempRoot,
        "AGENTS.md",
        "- Spec: `.agent/specs/missing.md`\n"
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]?.rule).toBe("valid-doc-links");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("passes when .agent/worktrees/ exists without .agent/specs/ and fails when .agent/specs/ exists with a broken .agent/specs/nonexistent.md link", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "virality-agent-worktrees-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: tempRoot });
      writeFileSync(join(tempRoot, ".gitignore"), ".agent/\n", "utf8");
      mkdirSync(join(tempRoot, ".agent/worktrees/issue-19"), { recursive: true });

      const docText =
        "- Spec: `.agent/specs/virality_product_spec.md`\n- Missing: [broken](.agent/specs/nonexistent.md)\n";

      // .agent/ is gitignored and .agent/specs/ does not exist locally -> skipped
      expect(checkDocLinks(tempRoot, "AGENTS.md", docText)).toEqual([]);

      // Once .agent/specs/ exists locally, broken links inside it are caught
      mkdirSync(join(tempRoot, ".agent/specs"), { recursive: true });
      const violations = checkDocLinks(tempRoot, "AGENTS.md", docText);
      expect(violations).toHaveLength(2);
      expect(violations.map((v) => v.rule)).toEqual([
        "valid-doc-links",
        "valid-doc-links"
      ]);
      expect(violations[1]?.message).toContain(".agent/specs/nonexistent.md");

      // When .agent/ is NOT gitignored, absent .agent/specs/ links are not skipped
      rmSync(join(tempRoot, ".agent/specs"), { recursive: true, force: true });
      writeFileSync(join(tempRoot, ".gitignore"), "", "utf8");
      const unignoredViolations = checkDocLinks(tempRoot, "AGENTS.md", docText);
      expect(unignoredViolations).toHaveLength(2);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("gitignores .handoff/ so local handoff artifacts do not dirty git status", () => {
    const gitignore = readFileSync(join(REPO_ROOT, ".gitignore"), "utf8");
    expect(gitignore.split(/\r?\n/)).toContain(".handoff/");

    const ignoredPath = execFileSync(
      "git",
      ["check-ignore", ".handoff/post-review.md"],
      { cwd: REPO_ROOT, encoding: "utf8" }
    ).trim();
    expect(ignoredPath).toBe(".handoff/post-review.md");
  });
});
