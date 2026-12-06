import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export type LintRuleId =
  | "no-stub-adapter-import-in-app"
  | "no-raw-zod-parse-in-routes"
  | "valid-doc-links";

export interface LintViolation {
  rule: LintRuleId;
  file: string;
  line: number;
  column: number;
  message: string;
}

const SCANNED_SOURCE_DIRS = ["src", "test", "scripts"] as const;
const ROOT_DOC_FILES = ["AGENTS.md", "CODING_STANDARDS.md"] as const;
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;
const STUB_SPECIFIER_PATTERN = /(?:^|\/)adapters\/stubs(?:\.(?:[cm]?[jt]sx?)|\/.*)?$/;
const RESOLVED_STUB_PATH_PATTERN = /^src\/server\/adapters\/stubs(?:\.(?:[cm]?[jt]sx?)|\/.*)?$/;
const ALLOWED_PARSE_RECEIVERS = new Set(["JSON", "Date"]);
const BACKTICK_REPO_PREFIXES = [
  "src/",
  "test/",
  "scripts/",
  "docs/",
  ".github/",
  ".agent/"
] as const;
const BACKTICK_ROOT_FILES = new Set([
  "GLOSSARY.md",
  "CODING_STANDARDS.md",
  "AGENTS.md",
  "package.json"
]);
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function getLineAndColumn(
  sourceFile: ts.SourceFile,
  node: ts.Node
): { line: number; column: number } {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile)
  );
  return { line: line + 1, column: character + 1 };
}

function isStubAdapterSpecifier(relativeFilePath: string, specifier: string): boolean {
  const normalized = toPosixPath(specifier);
  if (STUB_SPECIFIER_PATTERN.test(normalized)) {
    return true;
  }
  if (normalized.startsWith(".")) {
    const resolved = posix.normalize(
      posix.join(posix.dirname(toPosixPath(relativeFilePath)), normalized)
    );
    return RESOLVED_STUB_PATH_PATTERN.test(resolved);
  }
  return false;
}

/**
 * Checks a single TypeScript source file in `src/server/services/` or `src/server/routes/`
 * for static or dynamic imports/re-exports from `adapters/stubs`.
 */
export function checkStubAdapterImports(
  relativeFilePath: string,
  sourceText: string,
  sourceFile: ts.SourceFile = ts.createSourceFile(
    relativeFilePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true
  )
): LintViolation[] {
  const normalizedPath = toPosixPath(relativeFilePath);
  if (
    !normalizedPath.startsWith("src/server/services/") &&
    !normalizedPath.startsWith("src/server/routes/")
  ) {
    return [];
  }

  const violations: LintViolation[] = [];

  const recordIfStub = (specifierNode: ts.Node, specifier: string): void => {
    if (!isStubAdapterSpecifier(normalizedPath, specifier)) {
      return;
    }
    const { line, column } = getLineAndColumn(sourceFile, specifierNode);
    violations.push({
      rule: "no-stub-adapter-import-in-app",
      file: normalizedPath,
      line,
      column,
      message: `Forbidden import from adapters/stubs ("${specifier}"). Inject ports/adapters from composition root instead.`
    });
  };

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      recordIfStub(node, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      recordIfStub(node, node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      recordIfStub(node, node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      const firstArg = node.arguments[0];
      if ((isDynamicImport || isRequire) && firstArg && ts.isStringLiteralLike(firstArg)) {
        recordIfStub(node, firstArg.text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

/**
 * Checks a single TypeScript source file in `src/server/routes/` for direct `.parse(...)`
 * or `.parseAsync(...)` calls on receivers other than `JSON` or `Date`.
 */
export function checkRawZodParseInRoute(
  relativeFilePath: string,
  sourceText: string,
  sourceFile: ts.SourceFile = ts.createSourceFile(
    relativeFilePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true
  )
): LintViolation[] {
  const normalizedPath = toPosixPath(relativeFilePath);
  if (!normalizedPath.startsWith("src/server/routes/")) {
    return [];
  }

  const violations: LintViolation[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      let methodName: string | undefined;
      let receiver: ts.Expression | undefined;

      if (ts.isPropertyAccessExpression(node.expression)) {
        methodName = node.expression.name.text;
        receiver = node.expression.expression;
      } else if (
        ts.isElementAccessExpression(node.expression) &&
        ts.isStringLiteralLike(node.expression.argumentExpression)
      ) {
        methodName = node.expression.argumentExpression.text;
        receiver = node.expression.expression;
      }

      if (methodName === "parse" || methodName === "parseAsync") {
        const isAllowedReceiver =
          methodName === "parse" &&
          receiver !== undefined &&
          ts.isIdentifier(receiver) &&
          ALLOWED_PARSE_RECEIVERS.has(receiver.text);

        if (!isAllowedReceiver) {
          const { line, column } = getLineAndColumn(sourceFile, node.expression);
          violations.push({
            rule: "no-raw-zod-parse-in-routes",
            file: normalizedPath,
            line,
            column,
            message: `Forbidden direct .${methodName}() call in route handler. Use parseJsonBody() or .safeParse() with AppError(400, "VALIDATION_ERROR", ...).`
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

function normalizeDocReference(rawTarget: string): string | null {
  const trimmed = rawTarget.trim();
  if (!trimmed || URL_SCHEME_PATTERN.test(trimmed) || trimmed.startsWith("//")) {
    return null;
  }
  if (trimmed.includes("*") || trimmed.includes("<") || trimmed.includes(">")) {
    return null;
  }
  const withoutFragment = trimmed.replace(/#.*$/, "");
  if (!withoutFragment) {
    return null;
  }
  return withoutFragment;
}

function isTrackableBacktickRepoPath(candidate: string): boolean {
  if (!candidate || /\s/.test(candidate)) {
    return false;
  }
  const stripped = candidate.replace(/^\.\//, "");
  return (
    BACKTICK_REPO_PREFIXES.some((prefix) => stripped.startsWith(prefix)) ||
    BACKTICK_ROOT_FILES.has(stripped)
  );
}

function buildCleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function isInsideGitWorkTree(absRoot: string): boolean {
  try {
    const output = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: absRoot,
      env: buildCleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return output === "true";
  } catch {
    return false;
  }
}

function isAgentIgnoredInGitignoreFile(absRoot: string): boolean {
  const gitignorePath = join(absRoot, ".gitignore");
  if (!existsSync(gitignorePath)) {
    return false;
  }
  const ignorePatterns = new Set([
    ".agent",
    ".agent/",
    "/.agent",
    "/.agent/",
    ".agent/*",
    ".agent/**",
    "/.agent/*",
    "/.agent/**"
  ]);
  const unignorePatterns = new Set(["!.agent", "!.agent/", "!/.agent", "!/.agent/"]);
  let ignored = false;
  for (const rawLine of readFileSync(gitignorePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (ignorePatterns.has(line)) {
      ignored = true;
    } else if (unignorePatterns.has(line)) {
      ignored = false;
    }
  }
  return ignored;
}

function isGitignoredAndUntrackedAgentTarget(
  absRoot: string,
  normalizedTarget: string
): boolean {
  if (isInsideGitWorkTree(absRoot)) {
    const env = buildCleanGitEnv();
    try {
      const tracked = execFileSync("git", ["ls-files", "--", normalizedTarget], {
        cwd: absRoot,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      }).trim();
      if (tracked.length > 0) {
        return false;
      }
      execFileSync("git", ["check-ignore", "-q", ".agent/"], {
        cwd: absRoot,
        env,
        stdio: "ignore"
      });
      if (normalizedTarget !== ".agent") {
        execFileSync("git", ["check-ignore", "-q", normalizedTarget], {
          cwd: absRoot,
          env,
          stdio: "ignore"
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  if (existsSync(join(absRoot, ".gitignore"))) {
    return isAgentIgnoredInGitignoreFile(absRoot);
  }

  return true;
}

function isAbsentGitignoredAgentPath(absRoot: string, targetPath: string): boolean {
  const normalized = toPosixPath(targetPath).replace(/^\.\//, "").replace(/\/+$/, "");
  if (normalized !== ".agent" && !normalized.startsWith(".agent/")) {
    return false;
  }

  const agentSubpath =
    normalized === ".agent"
      ? ".agent"
      : `.agent/${normalized.slice(".agent/".length).split("/")[0]}`;
  if (existsSync(join(absRoot, agentSubpath))) {
    return false;
  }

  return isGitignoredAndUntrackedAgentTarget(absRoot, normalized);
}

/**
 * Verifies relative markdown links and backticked repository paths in `AGENTS.md`
 * or `CODING_STANDARDS.md` resolve on disk.
 */
export function checkDocLinks(
  rootDir: string,
  relativeDocPath: string,
  markdownText: string
): LintViolation[] {
  const absRoot = resolve(rootDir);
  const docDir = dirname(resolve(absRoot, relativeDocPath));
  const violations: LintViolation[] = [];
  const lines = markdownText.split(/\r?\n/);

  let inFence = false;
  const markdownLinkRegex = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const inlineCodeRegex = /`([^`\n]+)`/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmedLine = line.trim();
    if (trimmedLine.startsWith("```") || trimmedLine.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }

    const lineNumber = i + 1;

    markdownLinkRegex.lastIndex = 0;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = markdownLinkRegex.exec(line)) !== null) {
      const rawTarget = linkMatch[1];
      if (!rawTarget) {
        continue;
      }
      const targetPath = normalizeDocReference(rawTarget);
      if (!targetPath) {
        continue;
      }
      const resolved = resolve(docDir, targetPath);
      const repoRel = relative(absRoot, resolved);
      if (isAbsentGitignoredAgentPath(absRoot, repoRel)) {
        continue;
      }
      if (!existsSync(resolved)) {
        violations.push({
          rule: "valid-doc-links",
          file: toPosixPath(relativeDocPath),
          line: lineNumber,
          column: linkMatch.index + 1,
          message: `Broken markdown link target "${rawTarget}" (resolved path does not exist on disk).`
        });
      }
    }

    inlineCodeRegex.lastIndex = 0;
    let codeMatch: RegExpExecArray | null;
    while ((codeMatch = inlineCodeRegex.exec(line)) !== null) {
      const rawCode = codeMatch[1];
      if (!rawCode) {
        continue;
      }
      const targetPath = normalizeDocReference(rawCode);
      if (!targetPath || !isTrackableBacktickRepoPath(targetPath)) {
        continue;
      }
      const normalized = targetPath.replace(/^\.\//, "");
      if (isAbsentGitignoredAgentPath(absRoot, normalized)) {
        continue;
      }
      const resolved = resolve(absRoot, normalized);
      if (!existsSync(resolved)) {
        violations.push({
          rule: "valid-doc-links",
          file: toPosixPath(relativeDocPath),
          line: lineNumber,
          column: codeMatch.index + 1,
          message: `Broken backticked repo path "${rawCode}" (path does not exist on disk).`
        });
      }
    }
  }

  return violations;
}

function collectSourceFiles(rootDir: string): string[] {
  const files: string[] = [];

  function walk(absDir: string): void {
    const entries = readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absEntry = join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absEntry);
      } else if (
        entry.isFile() &&
        TS_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
        !entry.name.endsWith(".d.ts")
      ) {
        files.push(absEntry);
      }
    }
  }

  for (const dir of SCANNED_SOURCE_DIRS) {
    const absDir = join(rootDir, dir);
    if (existsSync(absDir)) {
      walk(absDir);
    }
  }

  return files;
}

/**
 * Runs all static repository lint rules against the explicit source/test/script
 * directories and root documentation files, never scanning `.agent/` or `node_modules/`.
 */
export function lintRepository(rootDir: string = process.cwd()): LintViolation[] {
  const absRoot = resolve(rootDir);
  const violations: LintViolation[] = [];

  const sourceFiles = collectSourceFiles(absRoot);
  for (const absFile of sourceFiles) {
    const relPath = toPosixPath(relative(absRoot, absFile));
    const sourceText = readFileSync(absFile, "utf8");
    const sourceFile = ts.createSourceFile(
      absFile,
      sourceText,
      ts.ScriptTarget.Latest,
      true
    );
    violations.push(...checkStubAdapterImports(relPath, sourceText, sourceFile));
    violations.push(...checkRawZodParseInRoute(relPath, sourceText, sourceFile));
  }

  for (const docFile of ROOT_DOC_FILES) {
    const absDoc = join(absRoot, docFile);
    if (existsSync(absDoc)) {
      const markdownText = readFileSync(absDoc, "utf8");
      violations.push(...checkDocLinks(absRoot, docFile, markdownText));
    }
  }

  return violations;
}

export function formatLintViolations(violations: LintViolation[]): string {
  return violations
    .map(
      (v) =>
        `${v.file}:${v.line}:${v.column} [${v.rule}] ${v.message}`
    )
    .join("\n");
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isExecutedDirectly()) {
  const violations = lintRepository(process.cwd());
  if (violations.length > 0) {
    process.stderr.write(`${formatLintViolations(violations)}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("Lint passed: 0 violations.\n");
  }
}
