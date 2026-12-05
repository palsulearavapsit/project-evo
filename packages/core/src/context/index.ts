import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveUserDirectoryRoots } from "../../../core-fs/src/index.js";

const execFileAsync = promisify(execFile);
const ignoredEntries = new Set([".git", "node_modules", ".ssh", ".gnupg", ".aws", "dist", "build"]);

export interface SystemContext {
  platform: NodeJS.Platform;
  architecture: string;
  shell: string;
  home: string;
  desktop: string;
  documents: string;
  downloads: string;
  runtimes: Record<"python" | "node" | "git", boolean>;
  cwd: string;
  tree: string[];
}

export async function collectSystemContext(): Promise<SystemContext> {
  const roots = await resolveUserDirectoryRoots({ home: os.homedir(), cwd: process.cwd() });
  const [python, node, git, tree] = await Promise.all([
    isInstalled(process.platform === "win32" ? "python" : "python3"),
    isInstalled("node"),
    isInstalled("git"),
    collectDirectoryTree(process.cwd())
  ]);
  return {
    platform: process.platform,
    architecture: os.arch(),
    shell: detectShell(),
    home: roots.home,
    desktop: roots.desktop,
    documents: roots.documents,
    downloads: roots.downloads,
    runtimes: { python, node, git },
    cwd: roots.cwd,
    tree
  };
}

function detectShell(): string {
  if (process.platform === "win32") {
    if (process.env.PSModulePath) {
      return "PowerShell";
    }
    return process.env.ComSpec ? "cmd" : "unknown";
  }
  const shellName = path.basename(process.env.SHELL ?? "");
  return shellName === "zsh" || shellName === "bash" ? shellName : "bash";
}

export async function resolveDesktop(home: string): Promise<string> {
  return (await resolveUserDirectoryRoots({ home })).desktop;
}

async function isInstalled(program: string): Promise<boolean> {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  try {
    await execFileAsync(locator, [program], { timeout: 1_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function collectDirectoryTree(root: string): Promise<string[]> {
  const lines: string[] = [];
  const limit = 100;
  async function visit(directory: string, depth: number, prefix: string): Promise<void> {
    if (depth > 2 || lines.length >= limit) {
      return;
    }
    const entries = await readdir(directory, { withFileTypes: true });
    const visible = entries
      .filter((entry) => !entry.name.startsWith(".") && !ignoredEntries.has(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of visible) {
      if (lines.length >= limit) {
        break;
      }
      lines.push(`${prefix}${entry.name}${entry.isDirectory() ? path.sep : ""}`);
      if (entry.isDirectory() && depth < 2) {
        await visit(path.join(directory, entry.name), depth + 1, `${prefix}  `);
      }
    }
  }

  try {
    await visit(root, 0, "");
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EACCES")) {
      throw error;
    }
  }
  if (lines.length === limit) {
    lines.push("… (tree truncated)");
  }
  return lines;
}
