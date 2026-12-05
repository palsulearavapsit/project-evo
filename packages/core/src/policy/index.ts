import path from "node:path";
import type { PermissionTier } from "../agent/types.js";
import {
  isAllowedInspectionCommand,
  isBlockedDestructiveCommand,
  isDeveloperCommand,
  isSafeReadOnlyDiagnosticCommand,
  isSafeMutationCommand
} from "../../../core-shell/src/index.js";

export type ApprovalMode = "default" | "strict" | "auto";

const protectedDirectories = [
  ".ssh",
  ".gnupg",
  ".aws",
  "Windows",
  "System32"
];

export function classifyShellCommand(command: string): PermissionTier {
  const normalized = command.trim();
  if (isBlockedDestructiveCommand(normalized)) {
    return 3;
  }
  if (isSafeReadOnlyDiagnosticCommand(normalized)) {
    return 2;
  }
  if (isAllowedInspectionCommand(normalized)) {
    return 0;
  }
  if (isSafeMutationCommand(normalized) || isDeveloperCommand(normalized)) {
    return 2;
  }
  return 3;
}

export function getShellCommandBlockReason(command: string): string {
  const reason = isBlockedDestructiveCommand(command)
    ? "Destructive and network-capable commands remain blocked."
    : "This command is not in the read-only command allowlist.";
  return `Blocked by Tier 3 policy. ${reason} Run a simple read-only command instead (e.g. Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM or nvidia-smi), and do NOT use the browser for local hardware checks.`;
}

export function isProtectedPath(target: string): boolean {
  const resolved = path.resolve(target);
  const home = path.resolve(process.env.USERPROFILE ?? process.env.HOME ?? "");
  const relativeToHome = path.relative(home, resolved);
  const parts = resolved.split(path.sep);
  return protectedDirectories.some((name) => parts.some((part) => part.toLowerCase() === name.toLowerCase()))
    || (relativeToHome !== "" && !relativeToHome.startsWith("..") && relativeToHome.split(path.sep)[0] === ".env");
}

export async function authorizeAction(
  tier: PermissionTier,
  label: string,
  mode: ApprovalMode,
  ask: (prompt: string) => Promise<string>
): Promise<boolean> {
  if (tier === 0 && mode !== "strict") {
    return true;
  }
  if (tier === 1 && mode !== "strict") {
    return true;
  }
  if (tier === 2 && mode === "auto") {
    return true;
  }
  if (tier === 3) {
    return false;
  }
  const prompt = `Approve Tier ${tier} action: ${label} [y/N] `;
  const answer = (await ask(prompt)).trim();
  return answer.toLowerCase() === "y";
}
