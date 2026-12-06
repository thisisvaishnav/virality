import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanWorktrees,
  createWorktree,
  formatCleanReport,
  parseWorktreeCliArgs
} from "../../scripts/worktrees.js";

const tempDirs: string[] = [];

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

function createTempGitRepo(): string {
  const rawDir = mkdtempSync(join(tmpdir(), "virality-worktrees-test-"));
  const repoDir = realpathSync(rawDir);
  tempDirs.push(repoDir);

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Test User"]);
  runGit(repoDir, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repoDir, "README.md"), "# Temp Repo\n", "utf8");
  runGit(repoDir, ["add", "README.md"]);
  runGit(repoDir, ["commit", "-m", "chore: initial commit"]);

  return repoDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("scripts/worktrees", () => {
  it("creates .agent/worktrees/<name> on feat/<name> from main by default and invokes offline install when lockfile exists", () => {
    const repoDir = createTempGitRepo();
    writeFileSync(join(repoDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    runGit(repoDir, ["add", "pnpm-lock.yaml"]);
    runGit(repoDir, ["commit", "-m", "chore: add lockfile"]);

    const installedPaths: string[] = [];
    const result = createWorktree({
      rootDir: repoDir,
      name: "issue-18",
      installDeps: (worktreePath) => {
        installedPaths.push(worktreePath);
      }
    });

    const expectedPath = join(repoDir, ".agent", "worktrees", "issue-18");
    expect(result.worktreePath).toBe(expectedPath);
    expect(result.branch).toBe("feat/issue-18");
    expect(result.baseRef).toBe("main");
    expect(existsSync(expectedPath)).toBe(true);
    expect(runGit(expectedPath, ["branch", "--show-current"])).toBe("feat/issue-18");
    expect(runGit(expectedPath, ["rev-parse", "HEAD"])).toBe(
      runGit(repoDir, ["rev-parse", "main"])
    );
    expect(installedPaths).toEqual([expectedPath]);
  });

  it("resolves primary repository root when invoked from an existing worktree and honors custom baseRef", () => {
    const repoDir = createTempGitRepo();
    runGit(repoDir, ["checkout", "-b", "feat/integration"]);
    writeFileSync(join(repoDir, "spec.md"), "spec\n", "utf8");
    runGit(repoDir, ["add", "spec.md"]);
    runGit(repoDir, ["commit", "-m", "docs: add spec"]);
    runGit(repoDir, ["checkout", "main"]);

    const first = createWorktree({
      rootDir: repoDir,
      name: "issue-a",
      installDeps: false
    });
    const second = createWorktree({
      rootDir: first.worktreePath,
      name: "issue-b",
      baseRef: "feat/integration",
      installDeps: false
    });

    expect(second.primaryRoot).toBe(repoDir);
    expect(second.worktreePath).toBe(join(repoDir, ".agent", "worktrees", "issue-b"));
    expect(existsSync(join(second.worktreePath, "spec.md"))).toBe(true);
    expect(runGit(second.worktreePath, ["rev-parse", "HEAD"])).toBe(
      runGit(repoDir, ["rev-parse", "feat/integration"])
    );
  });

  it("removes a merged and clean worktree and deletes its local branch while preserving the primary repo", () => {
    const repoDir = createTempGitRepo();
    const created = createWorktree({
      rootDir: repoDir,
      name: "merged-ticket",
      installDeps: false
    });

    // Make a commit in the worktree and merge it into main.
    writeFileSync(join(created.worktreePath, "feature.txt"), "done\n", "utf8");
    runGit(created.worktreePath, ["add", "feature.txt"]);
    runGit(created.worktreePath, ["commit", "-m", "feat: add feature"]);
    runGit(repoDir, ["merge", "--no-ff", created.branch, "-m", "merge merged-ticket"]);

    const result = cleanWorktrees({
      rootDir: repoDir,
      cwd: repoDir,
      target: "main"
    });

    expect(result.exitCode).toBe(0);
    expect(result.removed.map((entry) => entry.branch)).toEqual(["feat/merged-ticket"]);
    expect(result.skipped).toEqual([]);
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(existsSync(repoDir)).toBe(true);
    expect(runGit(repoDir, ["branch", "--list", "feat/merged-ticket"])).toBe("");
    const worktreeList = runGit(repoDir, ["worktree", "list", "--porcelain"]);
    expect(worktreeList).not.toContain("merged-ticket");
  });

  it("removes a merged and clean worktree even when it contains gitignored node_modules", () => {
    const repoDir = createTempGitRepo();
    writeFileSync(join(repoDir, ".gitignore"), "node_modules/\n", "utf8");
    runGit(repoDir, ["add", ".gitignore"]);
    runGit(repoDir, ["commit", "-m", "chore: ignore node_modules"]);

    const created = createWorktree({
      rootDir: repoDir,
      name: "merged-with-deps",
      installDeps: false
    });
    mkdirSync(join(created.worktreePath, "node_modules", "pkg"), { recursive: true });
    writeFileSync(
      join(created.worktreePath, "node_modules", "pkg", "index.js"),
      "module.exports = {};\n",
      "utf8"
    );

    const result = cleanWorktrees({
      rootDir: repoDir,
      cwd: repoDir,
      target: "main"
    });

    expect(result.exitCode).toBe(0);
    expect(result.removed.map((entry) => entry.branch)).toEqual(["feat/merged-with-deps"]);
    expect(existsSync(created.worktreePath)).toBe(false);
  });

  it("refuses and preserves worktrees with unmerged commits or dirty uncommitted files with explicit diagnostics", () => {
    const repoDir = createTempGitRepo();
    const unmerged = createWorktree({
      rootDir: repoDir,
      name: "unmerged-ticket",
      installDeps: false
    });
    writeFileSync(join(unmerged.worktreePath, "wip.txt"), "unmerged\n", "utf8");
    runGit(unmerged.worktreePath, ["add", "wip.txt"]);
    runGit(unmerged.worktreePath, ["commit", "-m", "feat: unmerged commit"]);

    const dirty = createWorktree({
      rootDir: repoDir,
      name: "dirty-ticket",
      installDeps: false
    });
    writeFileSync(join(dirty.worktreePath, "scratch.txt"), "dirty\n", "utf8");

    const result = cleanWorktrees({
      rootDir: repoDir,
      cwd: repoDir,
      target: "main"
    });
    const report = formatCleanReport(result);

    expect(result.exitCode).toBe(1);
    expect(result.removed).toEqual([]);
    expect(result.skipped).toHaveLength(2);
    expect(existsSync(unmerged.worktreePath)).toBe(true);
    expect(existsSync(dirty.worktreePath)).toBe(true);
    expect(runGit(repoDir, ["branch", "--list", "feat/unmerged-ticket"])).toContain(
      "feat/unmerged-ticket"
    );
    expect(runGit(repoDir, ["branch", "--list", "feat/dirty-ticket"])).toContain(
      "feat/dirty-ticket"
    );
    expect(report).toContain("unmerged commits relative to main");
    expect(report).toContain("dirty working tree");
  });

  it("makes no filesystem or git deletions in --dry-run mode", () => {
    const repoDir = createTempGitRepo();
    const merged = createWorktree({
      rootDir: repoDir,
      name: "dry-merged",
      installDeps: false
    });
    const unmerged = createWorktree({
      rootDir: repoDir,
      name: "dry-unmerged",
      installDeps: false
    });
    writeFileSync(join(unmerged.worktreePath, "wip.txt"), "wip\n", "utf8");
    runGit(unmerged.worktreePath, ["add", "wip.txt"]);
    runGit(unmerged.worktreePath, ["commit", "-m", "feat: wip"]);

    const result = cleanWorktrees({
      rootDir: repoDir,
      cwd: repoDir,
      target: "main",
      dryRun: true
    });
    const report = formatCleanReport(result);

    expect(result.exitCode).toBe(0);
    expect(result.removed.map((entry) => entry.branch)).toEqual(["feat/dry-merged"]);
    expect(result.removed[0]?.dryRun).toBe(true);
    expect(result.skipped.map((entry) => entry.branch)).toEqual(["feat/dry-unmerged"]);
    expect(existsSync(merged.worktreePath)).toBe(true);
    expect(existsSync(unmerged.worktreePath)).toBe(true);
    expect(runGit(repoDir, ["branch", "--list", "feat/dry-merged"])).toContain(
      "feat/dry-merged"
    );
    expect(report).toContain("WOULD REMOVE");
    expect(report).toContain("REFUSED");
  });

  it("never deletes the current working directory worktree even with --force, while --force removes other dirty/unmerged worktrees", () => {
    const repoDir = createTempGitRepo();
    const currentWt = createWorktree({
      rootDir: repoDir,
      name: "current-wt",
      installDeps: false
    });
    const otherDirtyWt = createWorktree({
      rootDir: repoDir,
      name: "other-dirty",
      installDeps: false
    });
    writeFileSync(join(otherDirtyWt.worktreePath, "dirty.txt"), "x\n", "utf8");

    const result = cleanWorktrees({
      rootDir: currentWt.worktreePath,
      cwd: currentWt.worktreePath,
      target: "main",
      force: true
    });

    expect(result.exitCode).toBe(0);
    expect(existsSync(currentWt.worktreePath)).toBe(true);
    expect(result.skipped.map((entry) => entry.worktreePath)).toEqual([
      currentWt.worktreePath
    ]);
    expect(existsSync(otherDirtyWt.worktreePath)).toBe(false);
    expect(result.removed.map((entry) => entry.branch)).toEqual(["feat/other-dirty"]);
    expect(runGit(repoDir, ["branch", "--list", "feat/other-dirty"])).toBe("");
  });

  it("parses create and clean CLI subcommands and flags", () => {
    expect(parseWorktreeCliArgs(["create", "issue-20"])).toEqual({
      command: "create",
      name: "issue-20",
      baseRef: "main"
    });
    expect(parseWorktreeCliArgs(["create", "issue-20", "feat/virality-spec"])).toEqual({
      command: "create",
      name: "issue-20",
      baseRef: "feat/virality-spec"
    });
    expect(
      parseWorktreeCliArgs(["clean", "--", "--target", "feat/virality-spec", "--dry-run", "--force"])
    ).toEqual({
      command: "clean",
      target: "feat/virality-spec",
      dryRun: true,
      force: true
    });
    expect(() => parseWorktreeCliArgs(["unknown"])).toThrow(/usage/i);
  });
});
