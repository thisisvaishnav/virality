import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatLintViolations, lintRepository } from "../../scripts/lint.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function createTempRepo(files: Record<string, string>): {
  rootDir: string;
  cleanup: () => void;
} {
  const rootDir = mkdtempSync(join(tmpdir(), "virality-lint-test-"));
  for (const [relativePath, content] of Object.entries(files)) {
    const absPath = join(rootDir, relativePath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return {
    rootDir,
    cleanup: () => rmSync(rootDir, { recursive: true, force: true })
  };
}

describe("scripts/lint", () => {
  it("passes on the clean repository without violations", () => {
    const violations = lintRepository(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  it("flags static, dynamic, and re-exported imports from adapters/stubs inside services and routes", () => {
    const temp = createTempRepo({
      "src/server/services/bad-service.ts": `import { SystemClock } from "../adapters/stubs.js";\nexport const c = new SystemClock();\n`,
      "src/server/routes/bad-route.ts": `export { extractYouTubeVideoId } from "../adapters/stubs.js";\nexport async function loadStub() {\n  return import("../adapters/stubs.js");\n}\n`,
      "src/server/services/ok-service.ts": `import type { ClockPort } from "../adapters/ports.js";\nexport type { ClockPort };\n`,
      "test/unit/ok.test.ts": `import { SystemClock } from "../../src/server/adapters/stubs.js";\nexport const c = new SystemClock();\n`,
      ".agent/worktrees/other/src/server/services/ignored.ts": `import { SystemClock } from "../adapters/stubs.js";\nexport const c = new SystemClock();\n`
    });
    try {
      const violations = lintRepository(temp.rootDir);
      expect(violations).toHaveLength(3);
      expect(violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
        {
          rule: "no-stub-adapter-import-in-app",
          file: "src/server/routes/bad-route.ts",
          line: 1
        },
        {
          rule: "no-stub-adapter-import-in-app",
          file: "src/server/routes/bad-route.ts",
          line: 3
        },
        {
          rule: "no-stub-adapter-import-in-app",
          file: "src/server/services/bad-service.ts",
          line: 1
        }
      ]);
    } finally {
      temp.cleanup();
    }
  });

  it("flags .parse() and .parseAsync() in routes while allowing JSON.parse, Date.parse, and .safeParse()", () => {
    const temp = createTempRepo({
      "src/server/routes/bad-parse.ts": [
        `import { z } from "zod";`,
        `const schema = z.object({ id: z.string() });`,
        `export async function handle(raw: string, iso: string) {`,
        `  const a = JSON.parse(raw);`,
        `  const b = Date.parse(iso);`,
        `  const c = schema.safeParse(a);`,
        `  const d = schema.parse(a);`,
        `  const e = await schema.parseAsync(a);`,
        `  return { a, b, c, d, e };`,
        `}`
      ].join("\n"),
      "src/server/routes/ok-parse.ts": [
        `import { z } from "zod";`,
        `const schema = z.object({ id: z.string() });`,
        `export function ok(raw: string, iso: string) {`,
        `  const parsed = JSON.parse(raw);`,
        `  const ts = Date.parse(iso);`,
        `  return { parsed, ts, res: schema.safeParse(parsed) };`,
        `}`
      ].join("\n"),
      "src/server/services/other.ts": [
        `export function parseSomething(schema: { parse: (v: unknown) => unknown }, v: unknown) {`,
        `  return schema.parse(v);`,
        `}`
      ].join("\n")
    });
    try {
      const violations = lintRepository(temp.rootDir);
      expect(violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
        {
          rule: "no-raw-zod-parse-in-routes",
          file: "src/server/routes/bad-parse.ts",
          line: 7
        },
        {
          rule: "no-raw-zod-parse-in-routes",
          file: "src/server/routes/bad-parse.ts",
          line: 8
        }
      ]);
    } finally {
      temp.cleanup();
    }
  });

  it("validates relative markdown links and backticked repo paths in AGENTS.md and CODING_STANDARDS.md", () => {
    const temp = createTempRepo({
      "package.json": `{"name":"temp"}\n`,
      "GLOSSARY.md": `# Glossary\n`,
      "src/server/app.ts": `export const ok = true;\n`,
      "AGENTS.md": [
        `# Agents`,
        `- Valid file link: [app](src/server/app.ts#L1-L5)`,
        `- Valid dir backtick: \`src/server/\``,
        `- Valid root doc: \`GLOSSARY.md\` and [pkg](package.json)`,
        `- Ignored URL: [site](https://example.com/docs/missing.md)`,
        `- Ignored anchor: [top](#agents)`,
        `- Ignored glob: \`src/server/*.ts\``,
        `- Ignored placeholder: \`src/server/<module>.ts\``,
        `- Broken link: [missing](docs/missing.md)`,
        `- Broken backtick: \`test/unit/missing.test.ts\``,
        `- Broken root ref: \`CODING_STANDARDS.md\``
      ].join("\n")
    });
    try {
      const violations = lintRepository(temp.rootDir);
      expect(violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
        {
          rule: "valid-doc-links",
          file: "AGENTS.md",
          line: 9
        },
        {
          rule: "valid-doc-links",
          file: "AGENTS.md",
          line: 10
        },
        {
          rule: "valid-doc-links",
          file: "AGENTS.md",
          line: 11
        }
      ]);
    } finally {
      temp.cleanup();
    }
  });

  it("checks CODING_STANDARDS.md, ignores node_modules/, and formats diagnostic lines", () => {
    const temp = createTempRepo({
      "CODING_STANDARDS.md": `See [bad](src/server/does-not-exist.ts).\n`,
      "node_modules/pkg/src/server/services/ignored.ts": `import { x } from "../adapters/stubs.js";\nexport { x };\n`
    });
    try {
      const violations = lintRepository(temp.rootDir);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toMatchObject({
        rule: "valid-doc-links",
        file: "CODING_STANDARDS.md",
        line: 1
      });
      expect(formatLintViolations(violations)).toContain(
        "CODING_STANDARDS.md:1:"
      );
      expect(formatLintViolations(violations)).toContain("[valid-doc-links]");
    } finally {
      temp.cleanup();
    }
  });
});
