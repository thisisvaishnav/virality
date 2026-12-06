import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_BASE_REF = "main";
const PROTECTED_BRANCHES = new Set(["main", "master"]);
const WORKTREE_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

export interface CreateWorktreeOptions {
  rootDir?: string;
  name: string;
  baseRef?: string;
  installDeps?: boolean | ((worktreePath: string) => void);
}

export interface CreateWorktreeResult {
  primaryRoot: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  installedDeps: boolean;
}

export interface CleanWorktreesOptions {
  rootDir?: string;
  cwd?: string;
  target?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface RemovedWorktreeEntry {
  worktreePath: string;
  branch: string | null;
  forced: boolean;
  dryRun: boolean;
  branchDeleted?: boolean;
  branchDeleteError?: string;
}

export interface SkippedWorktreeEntry {
  worktreePath: string;
  branch: string | null;
  reasons: string[];
  refused: boolean;
}

export interface CleanWorktreesResult {
  primaryRoot: string;
  target: string;
  dryRun: boolean;
  force: boolean;
  removed: RemovedWorktreeEntry[];
  skipped: SkippedWorktreeEntry[];
  prunedCount: number;
  exitCode: number;
}

interface ParsedWorktree {
  worktreePath: string;
  branch: string | null;
  detached: boolean;
  prunable: boolean;
}

function execGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trimEnd();
}

function runPnpmInstallOffline(worktreePath: string): void {
  execFileSync("pnpm", ["install", "--offline"], {
    cwd: worktreePath,
    stdio: "inherit"
  });
}

function resolvePrimaryRepoRoot(startDir: string): string {
  const absStart = realpathSync(resolve(startDir));
  const porcelain = execGit(absStart, ["worktree", "list", "--porcelain"]);
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      const candidate = line.slice("worktree ".length).trim();
      return realpathSync(candidate);
    }
  }
  throw new Error(`Unable to determine primary git repository root from "${absStart}".`);
}

function validateWorktreeName(name: string): void {
  if (!name || name === "." || name === ".." || !WORKTREE_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid worktree name "${name}". Use alphanumeric characters, '.', '_', or '-' only.`
    );
  }
}

function rollbackCreatedWorktree(primaryRoot: string, worktreePath: string, branch: string): void {
  const targetPath = tryRealpath(worktreePath);
  try {
    execGit(primaryRoot, ["worktree", "remove", "--force", targetPath]);
  } catch {
    rmSync(targetPath, { recursive: true, force: true });
    try {
      execGit(primaryRoot, ["worktree", "prune"]);
    } catch {
      // Best-effort cleanup; original setup error will be rethrown.
    }
  }
  if (existsSync(targetPath)) {
    rmSync(targetPath, { recursive: true, force: true });
  }
  try {
    execGit(primaryRoot, ["branch", "-D", branch]);
  } catch {
    // Best-effort cleanup; original setup error will be rethrown.
  }
}

/**
 * Creates `.agent/worktrees/<name>` on branch `feat/<name>` based on `baseRef` (default `main`),
 * and runs `pnpm install --offline` when dependencies are needed.
 */
export function createWorktree(options: CreateWorktreeOptions): CreateWorktreeResult {
  validateWorktreeName(options.name);
  const baseRef = options.baseRef ?? DEFAULT_BASE_REF;
  const primaryRoot = resolvePrimaryRepoRoot(options.rootDir ?? process.cwd());
  const worktreesDir = join(primaryRoot, ".agent", "worktrees");
  const worktreePath = join(worktreesDir, options.name);
  const branch = `feat/${options.name}`;

  if (existsSync(worktreePath)) {
    throw new Error(`Worktree path already exists: ${worktreePath}`);
  }

  // Verify baseRef resolves to a commit before mutating git state.
  execGit(primaryRoot, ["rev-parse", "--verify", `${baseRef}^{commit}`]);

  mkdirSync(worktreesDir, { recursive: true });
  execGit(primaryRoot, ["worktree", "add", "-b", branch, worktreePath, baseRef]);

  try {
    const resolvedWorktreePath = realpathSync(worktreePath);
    const needsInstall =
      existsSync(join(resolvedWorktreePath, "pnpm-lock.yaml")) &&
      !existsSync(join(resolvedWorktreePath, "node_modules"));

    let installedDeps = false;
    if (needsInstall && options.installDeps !== false) {
      if (typeof options.installDeps === "function") {
        options.installDeps(resolvedWorktreePath);
      } else {
        runPnpmInstallOffline(resolvedWorktreePath);
      }
      installedDeps = true;
    }

    return {
      primaryRoot,
      worktreePath: resolvedWorktreePath,
      branch,
      baseRef,
      installedDeps
    };
  } catch (error) {
    rollbackCreatedWorktree(primaryRoot, worktreePath, branch);
    throw error;
  }
}

function tryRealpath(targetPath: string): string {
  const abs = resolve(targetPath);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

function isPathWithin(candidatePath: string, containerPath: string): boolean {
  const rel = relative(containerPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

function parseWorktreeList(porcelainOutput: string): ParsedWorktree[] {
  const entries: ParsedWorktree[] = [];
  const blocks = porcelainOutput
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean);

  for (const block of blocks) {
    let worktreePath = "";
    let branch: string | null = null;
    let detached = false;
    let prunable = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        worktreePath = tryRealpath(line.slice("worktree ".length).trim());
      } else if (line.startsWith("branch refs/heads/")) {
        branch = line.slice("branch refs/heads/".length).trim();
      } else if (line === "detached") {
        detached = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }

    if (worktreePath) {
      entries.push({ worktreePath, branch, detached, prunable });
    }
  }

  return entries;
}

function isBranchMerged(primaryRoot: string, branch: string, target: string): boolean {
  const check = spawnSync("git", ["merge-base", "--is-ancestor", branch, target], {
    cwd: primaryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });
  return check.status === 0;
}

function isProtectedBranch(branch: string, target: string): boolean {
  return PROTECTED_BRANCHES.has(branch) || branch === target || target === `refs/heads/${branch}`;
}

function isWorkingTreeDirty(worktreePath: string): boolean {
  const status = execGit(worktreePath, ["status", "--porcelain", "--untracked-files=all"]);
  return status.trim().length > 0;
}

function pruneStaleWorktrees(
  primaryRoot: string,
  parsedEntries: ParsedWorktree[],
  dryRun: boolean
): number {
  const prunableCount = parsedEntries.filter((entry) => entry.prunable).length;
  if (prunableCount > 0 && !dryRun) {
    execGit(primaryRoot, ["worktree", "prune"]);
  }
  return prunableCount;
}

function indexRegisteredWorktrees(parsedEntries: ParsedWorktree[]): Map<string, ParsedWorktree> {
  const registeredByPath = new Map<string, ParsedWorktree>();
  for (const entry of parsedEntries) {
    if (!entry.prunable) {
      registeredByPath.set(entry.worktreePath, entry);
    }
  }
  return registeredByPath;
}

function collectSkipReasons(
  primaryRoot: string,
  entry: ParsedWorktree,
  target: string
): string[] {
  const reasons: string[] = [];
  const dirty = existsSync(entry.worktreePath) && isWorkingTreeDirty(entry.worktreePath);
  if (dirty) {
    reasons.push("dirty working tree");
  }

  if (entry.detached || !entry.branch) {
    reasons.push("detached HEAD");
  } else if (!isBranchMerged(primaryRoot, entry.branch, target)) {
    reasons.push(`unmerged commits relative to ${target}`);
  }
  return reasons;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim()) {
      return stderr.trim();
    }
    return error.message;
  }
  return String(error);
}

function deleteWorktreeBranch(
  primaryRoot: string,
  branch: string,
  target: string,
  forced: boolean
): { branchDeleted: boolean; branchDeleteError?: string } {
  if (isProtectedBranch(branch, target)) {
    return { branchDeleted: false };
  }

  const branchArgs = forced ? ["branch", "-D", branch] : ["branch", "-d", branch];
  try {
    execGit(primaryRoot, branchArgs);
    return { branchDeleted: true };
  } catch (error) {
    return {
      branchDeleted: false,
      branchDeleteError: formatErrorMessage(error)
    };
  }
}

function removeManagedWorktree(
  primaryRoot: string,
  entry: ParsedWorktree,
  target: string,
  forced: boolean,
  dryRun: boolean
): RemovedWorktreeEntry {
  let branchOutcome: { branchDeleted: boolean; branchDeleteError?: string } | undefined;

  if (!dryRun) {
    const removeArgs = forced
      ? ["worktree", "remove", "--force", entry.worktreePath]
      : ["worktree", "remove", entry.worktreePath];
    execGit(primaryRoot, removeArgs);

    if (entry.branch) {
      branchOutcome = deleteWorktreeBranch(primaryRoot, entry.branch, target, forced);
    }
  }

  return {
    worktreePath: entry.worktreePath,
    branch: entry.branch,
    forced,
    dryRun,
    ...(branchOutcome !== undefined
      ? {
          branchDeleted: branchOutcome.branchDeleted,
          ...(branchOutcome.branchDeleteError
            ? { branchDeleteError: branchOutcome.branchDeleteError }
            : {})
        }
      : {})
  };
}

function collectOrphanWorktreeDirs(
  managedRoot: string,
  registeredByPath: Map<string, ParsedWorktree>
): SkippedWorktreeEntry[] {
  if (!existsSync(managedRoot)) {
    return [];
  }

  const orphans: SkippedWorktreeEntry[] = [];
  const dirEntries = readdirSync(managedRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const dirEntry of dirEntries) {
    if (!dirEntry.isDirectory()) {
      continue;
    }
    const candidatePath = tryRealpath(join(managedRoot, dirEntry.name));
    if (registeredByPath.has(candidatePath)) {
      continue;
    }
    orphans.push({
      worktreePath: candidatePath,
      branch: null,
      reasons: ["unregistered directory under .agent/worktrees"],
      refused: true
    });
  }
  return orphans;
}

/**
 * Scans `.agent/worktrees/*` and `git worktree list`, removing worktrees whose branches
 * are merged into `target` and whose working trees are clean. Refuses unmerged or dirty
 * worktrees with explicit diagnostics unless `force` is enabled.
 */
export function cleanWorktrees(options: CleanWorktreesOptions = {}): CleanWorktreesResult {
  const target = options.target ?? DEFAULT_BASE_REF;
  const dryRun = options.dryRun ?? false;
  const force = options.force ?? false;
  const primaryRoot = resolvePrimaryRepoRoot(options.rootDir ?? process.cwd());
  const cwdReal = tryRealpath(options.cwd ?? process.cwd());
  const managedRoot = join(primaryRoot, ".agent", "worktrees");

  // Validate target ref exists.
  execGit(primaryRoot, ["rev-parse", "--verify", `${target}^{commit}`]);

  const parsedEntries = parseWorktreeList(
    execGit(primaryRoot, ["worktree", "list", "--porcelain"])
  );
  const prunedCount = pruneStaleWorktrees(primaryRoot, parsedEntries, dryRun);
  const registeredByPath = indexRegisteredWorktrees(parsedEntries);

  const removed: RemovedWorktreeEntry[] = [];
  const skipped: SkippedWorktreeEntry[] = [];

  for (const entry of registeredByPath.values()) {
    if (
      entry.worktreePath === primaryRoot ||
      !isPathWithin(entry.worktreePath, managedRoot) ||
      entry.worktreePath === managedRoot
    ) {
      continue;
    }

    if (isPathWithin(cwdReal, entry.worktreePath)) {
      skipped.push({
        worktreePath: entry.worktreePath,
        branch: entry.branch,
        reasons: ["current working directory worktree"],
        refused: false
      });
      continue;
    }

    const reasons = collectSkipReasons(primaryRoot, entry, target);
    if (reasons.length > 0 && !force) {
      skipped.push({
        worktreePath: entry.worktreePath,
        branch: entry.branch,
        reasons,
        refused: true
      });
      continue;
    }

    const forced = reasons.length > 0 && force;
    removed.push(removeManagedWorktree(primaryRoot, entry, target, forced, dryRun));
  }

  skipped.push(...collectOrphanWorktreeDirs(managedRoot, registeredByPath));

  const hasRefused = skipped.some((entry) => entry.refused);
  const exitCode = !dryRun && hasRefused ? 1 : 0;

  return {
    primaryRoot,
    target,
    dryRun,
    force,
    removed,
    skipped,
    prunedCount,
    exitCode
  };
}

/**
 * Formats a human-readable summary of removed and skipped worktrees.
 */
export function formatCleanReport(result: CleanWorktreesResult): string {
  const lines: string[] = [];
  const modeLabel = result.dryRun ? " (dry-run)" : "";

  for (const entry of result.removed) {
    const verb = entry.dryRun ? "WOULD REMOVE" : "REMOVED";
    const forceNote = entry.forced ? " [forced]" : "";
    const branchLabel = entry.branch ? ` (${entry.branch})` : "";
    let branchNote = "";
    if (entry.branchDeleteError) {
      branchNote = ` [branch not deleted: ${entry.branchDeleteError}]`;
    } else if (!entry.dryRun && entry.branch && entry.branchDeleted === false) {
      branchNote = " [protected branch kept]";
    }
    lines.push(`${verb}${forceNote}: ${entry.worktreePath}${branchLabel}${branchNote}`);
  }

  for (const entry of result.skipped) {
    const verb = entry.refused ? "REFUSED" : "SKIPPED";
    const branchLabel = entry.branch ? ` (${entry.branch})` : "";
    lines.push(`${verb}: ${entry.worktreePath}${branchLabel} — ${entry.reasons.join("; ")}`);
  }

  if (result.prunedCount > 0) {
    const pruneVerb = result.dryRun ? "WOULD PRUNE" : "PRUNED";
    lines.push(`${pruneVerb}: ${result.prunedCount} stale worktree metadata entry(ies)`);
  }

  if (lines.length === 0) {
    lines.push(`No managed worktrees found under .agent/worktrees${modeLabel}.`);
  } else {
    lines.push(
      `Summary${modeLabel}: target=${result.target}, ${result.dryRun ? "wouldRemove" : "removed"}=${result.removed.length}, skipped=${result.skipped.length}`
    );
  }

  return lines.join("\n");
}

export type WorktreeCliCommand =
  | {
      command: "create";
      name: string;
      baseRef: string;
    }
  | {
      command: "clean";
      target: string;
      dryRun: boolean;
      force: boolean;
    };

const CLI_USAGE =
  "Usage: tsx scripts/worktrees.ts <create <name> [baseRef] | clean [--target <ref>] [--dry-run] [--force]>";

/**
 * Parses CLI arguments for the `create` and `clean` worktree subcommands.
 */
export function parseWorktreeCliArgs(argv: string[]): WorktreeCliCommand {
  const args = argv.filter((arg) => arg !== "--");
  const subcommand = args[0];

  if (subcommand === "create") {
    const positionals = args.slice(1);
    const name = positionals[0];
    if (!name || name.startsWith("-")) {
      throw new Error(CLI_USAGE);
    }
    if (positionals.length > 2) {
      throw new Error(`Unexpected extra arguments for create. ${CLI_USAGE}`);
    }
    const baseRef = positionals[1] ?? DEFAULT_BASE_REF;
    return { command: "create", name, baseRef };
  }

  if (subcommand === "clean") {
    let target = DEFAULT_BASE_REF;
    let dryRun = false;
    let force = false;

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--dry-run") {
        dryRun = true;
      } else if (arg === "--force") {
        force = true;
      } else if (arg === "--target") {
        const next = args[i + 1];
        if (!next || next.startsWith("-")) {
          throw new Error(`Missing value for --target. ${CLI_USAGE}`);
        }
        target = next;
        i++;
      } else if (arg?.startsWith("--target=")) {
        const value = arg.slice("--target=".length);
        if (!value) {
          throw new Error(`Missing value for --target=. ${CLI_USAGE}`);
        }
        target = value;
      } else {
        throw new Error(`Unknown option "${arg}". ${CLI_USAGE}`);
      }
    }

    return { command: "clean", target, dryRun, force };
  }

  throw new Error(CLI_USAGE);
}

/**
 * CLI entry point returning the process exit code.
 */
export function runWorktreeCli(argv: string[] = process.argv.slice(2)): number {
  const parsed = parseWorktreeCliArgs(argv);
  if (parsed.command === "create") {
    const created = createWorktree({
      name: parsed.name,
      baseRef: parsed.baseRef
    });
    process.stdout.write(
      `Created worktree ${created.worktreePath} on branch ${created.branch} (base ${created.baseRef}).\n`
    );
    return 0;
  }

  const result = cleanWorktrees({
    target: parsed.target,
    dryRun: parsed.dryRun,
    force: parsed.force
  });
  const report = formatCleanReport(result);
  if (result.exitCode !== 0) {
    process.stderr.write(`${report}\n`);
  } else {
    process.stdout.write(`${report}\n`);
  }
  return result.exitCode;
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isExecutedDirectly()) {
  try {
    process.exitCode = runWorktreeCli(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
