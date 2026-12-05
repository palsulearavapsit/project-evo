import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const execFileAsync = promisify(execFile);

export const shellExecSchema = z.object({
  command: z.string().min(1).max(512).describe("A local inspection, development, or workspace creation command")
});

const inspectionCommands = new Set([
  "pwd",
  "ls",
  "git status --short",
  "git diff --stat",
  "git --version",
  "node --version",
  "python --version",
  "python3 --version"
]);

const developerPrograms = new Set([
  "python",
  "python3",
  "python.exe",
  "python3.exe",
  "pip",
  "pip3",
  "pip.exe",
  "pip3.exe",
  "git",
  "git.exe",
  "dir",
  "findstr",
  "findstr.exe",
  "get-childitem"
]);

const readOnlyPowerShellCommands = new Set([
  "get-ciminstance",
  "get-wmiobject",
  "get-computerinfo",
  "get-psdrive",
  "get-process",
  "get-service"
]);

const destructivePatterns = [
  /(?:^|[\s;&|])rm\s+-[^\s]*r[^\s]*f|(?:^|[\s;&|])rm\s+-[^\s]*f[^\s]*r(?:\s|$)/i,
  /(?:^|[\s;&|])del\s+\/s(?:\s|$)/i,
  /(?:^|[\s;&|])format(?:\s|$)/i,
  /(?:^|[\s;&|])sudo(?:\s|$)/i,
  /(?:^|[\s;&|])(?:mkfs|diskpart|diskutil)(?:\s|$)/i,
  /(?:^|[\s;&|])chmod\s+777(?:\s|$)/i,
  /(?:^|[\s;&|])dd\s+if=/i,
  /(?:^|[\s;&|])(?:remove-item|ri|rmdir|stop-process|kill|taskkill|set-executionpolicy|invoke-expression|iex|invoke-webrequest|iwr|invoke-restmethod|irm|invoke-command|start-process|start-job|start-service|stop-service|restart-service|set-service|new-item|set-item|set-itemproperty|new-itemproperty|remove-itemproperty|set-content|add-content|clear-content|out-file|copy-item|move-item|rename-item|curl(?:\.exe)?|wget(?:\.exe)?)(?:\s|$)/i,
  /(?:^|[\s;&|])reg(?:\.exe)?\s+(?:add|delete|import|restore)(?:\s|$)/i,
  /(?:^|[\s;&|])git\s+clean\s+-[^\s]*f/i
];

export function isAllowedInspectionCommand(command: string): boolean {
  return inspectionCommands.has(command.trim());
}

export function isSafeMutationCommand(command: string): boolean {
  return parseSafeMutationCommand(command) !== undefined;
}

export function isBlockedDestructiveCommand(command: string): boolean {
  return destructivePatterns.some((pattern) => pattern.test(command.trim()));
}

export function isSafeReadOnlyDiagnosticCommand(command: string): boolean {
  const normalized = command.trim();
  if (!normalized || isBlockedDestructiveCommand(normalized)) {
    return false;
  }
  const wrappedScript = unwrapPowerShellCommand(normalized);
  if (wrappedScript !== undefined) {
    return isSafeDiagnosticPipeline(wrappedScript);
  }
  if (isSafeDiagnosticPipeline(normalized)) {
    return true;
  }
  return isSafeNativeDiagnosticCommand(normalized);
}

export function isDeveloperCommand(command: string): boolean {
  const normalized = command.trim();
  if (!normalized || /[;&|><\r\n`]/.test(normalized) || isBlockedDestructiveCommand(normalized)) {
    return false;
  }
  const tokens = tokenizeCommand(normalized);
  return tokens !== undefined && developerPrograms.has(tokens[0].toLowerCase());
}

function parseSafeMutationCommand(command: string): { operation: "mkdir" | "touch"; name: string } | undefined {
  const match = /^(mkdir(?: -p)?|touch) ([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(command.trim());
  if (!match) {
    return undefined;
  }
  const name = match[2];
  if (name === "." || name === ".." || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)) {
    return undefined;
  }
  return { operation: match[1].startsWith("mkdir") ? "mkdir" : "touch", name };
}

export async function executeShellCommand(command: string, cwd = process.cwd()): Promise<{
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}> {
  const normalized = command.trim();
  if (isBlockedDestructiveCommand(normalized)) {
    throw new Error("Command blocked by Tier 3 policy.");
  }
  if (isSafeMutationCommand(normalized)) {
    const parsed = parseSafeMutationCommand(normalized);
    if (!parsed) {
      throw new Error("Could not parse the approved workspace command.");
    }
    const target = path.join(cwd, parsed.name);
    if (parsed.operation === "mkdir") {
      await mkdir(target, { recursive: normalized.startsWith("mkdir -p") });
      if (!(await stat(target)).isDirectory()) {
        throw new Error(`Directory creation could not be verified: ${target}`);
      }
      return { command: normalized, cwd, stdout: target, stderr: "", exitCode: 0 };
    }
    const handle = await open(target, "wx");
    await handle.close();
    const verified = await stat(target);
    if (!verified.isFile()) {
      throw new Error(`File creation could not be verified: ${target}`);
    }
    return { command: normalized, cwd, stdout: target, stderr: "", exitCode: 0 };
  }
  const powershellScript = getPowerShellDiagnosticScript(normalized);
  if (powershellScript !== undefined) {
    const executable = process.platform === "win32" ? "powershell.exe" : "pwsh";
    return executeExternalCommand(
      normalized,
      cwd,
      executable,
      ["-NoProfile", "-NonInteractive", "-Command", powershellScript]
    );
  }
  if (!isAllowedInspectionCommand(normalized)
    && !isSafeReadOnlyDiagnosticCommand(normalized)
    && !isDeveloperCommand(normalized)) {
    throw new Error("Command blocked: only approved inspection, development, and simple workspace commands are supported.");
  }
  if (normalized === "pwd") {
    return { command: normalized, cwd, stdout: `${cwd}${path.sep}`, stderr: "", exitCode: 0 };
  }
  if (normalized === "ls" || normalized.toLowerCase() === "dir" || normalized.toLowerCase() === "get-childitem") {
    return listDirectoryCommand(normalized, [], cwd);
  }

  const tokens = tokenizeCommand(normalized);
  if (!tokens) {
    throw new Error("Command contains unsupported quoting.");
  }
  if (["dir", "get-childitem"].includes(tokens[0].toLowerCase())) {
    return listDirectoryCommand(normalized, tokens.slice(1), cwd);
  }
  const [program, ...args] = tokens;
  return executeExternalCommand(normalized, cwd, program, args);
}

function getPowerShellDiagnosticScript(command: string): string | undefined {
  const wrappedScript = unwrapPowerShellCommand(command);
  if (wrappedScript !== undefined) {
    return isSafeDiagnosticPipeline(wrappedScript) ? wrappedScript : undefined;
  }
  return isSafeDiagnosticPipeline(command)
    && (startsWithPowerShellDiagnostic(command) || command.includes("|"))
    ? command
    : undefined;
}

function unwrapPowerShellCommand(command: string): string | undefined {
  const match = /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:(?:-NoProfile|-NonInteractive)\s+)*(?:-Command|-c)\s+([\s\S]+)$/i.exec(command.trim());
  if (!match) {
    return undefined;
  }
  let script = match[1].trim();
  const quote = script[0];
  if ((quote === "\"" || quote === "'") && script[script.length - 1] === quote) {
    script = script.slice(1, -1);
  }
  return script;
}

function startsWithPowerShellDiagnostic(script: string): boolean {
  const firstCommand = /^\s*([A-Za-z][\w-]*)/.exec(script)?.[1]?.toLowerCase();
  return firstCommand !== undefined && readOnlyPowerShellCommands.has(firstCommand);
}

function isSafeDiagnosticPipeline(script: string): boolean {
  if (/[\r\n]/.test(script)) {
    return false;
  }
  const statements = splitPowerShellTopLevel(script, ";");
  if (!statements || statements.length === 0 || statements.length > 6) {
    return false;
  }
  return statements.every((statement) => {
    const stages = splitPowerShellTopLevel(statement, "|");
    if (!stages || stages.length === 0 || stages.length > 6 || stages.some((stage) => !stage.trim())) {
      return false;
    }
    const [firstCommand, ...pipelineCommands] = stages.map((stage) => stage.trim());
    return isSafeDiagnosticSource(firstCommand) && pipelineCommands.every(isSafeDiagnosticPipelineStage);
  });
}

function splitPowerShellTopLevel(script: string, separator: ";" | "|" | ","): string[] | undefined {
  const parts: string[] = [];
  let start = 0;
  let quote: "'" | "\"" | undefined;
  let braces = 0;
  let parentheses = 0;
  let brackets = 0;
  for (let index = 0; index < script.length; index += 1) {
    const character = script[index];
    if (character === "$" && script[index + 1] === "(") {
      return undefined;
    }
    if (quote) {
      if (character === quote) {
        if (script[index + 1] === quote) {
          index += 1;
        } else {
          quote = undefined;
        }
      } else if (character === "`") {
        return undefined;
      }
      continue;
    }
    if (character === "'" || character === "\"") {
      quote = character;
      continue;
    }
    if (character === "`" || character === "&" || (character === "$" && script[index + 1] === "(")) {
      return undefined;
    }
    if (character === "{") {
      braces += 1;
    } else if (character === "}") {
      braces -= 1;
    } else if (character === "(") {
      parentheses += 1;
    } else if (character === ")") {
      parentheses -= 1;
    } else if (character === "[") {
      brackets += 1;
    } else if (character === "]") {
      brackets -= 1;
    }
    if (braces < 0 || parentheses < 0 || brackets < 0) {
      return undefined;
    }
    if (character === separator && braces === 0 && parentheses === 0 && brackets === 0) {
      parts.push(script.slice(start, index));
      start = index + 1;
    }
  }
  if (quote || braces !== 0 || parentheses !== 0 || brackets !== 0) {
    return undefined;
  }
  parts.push(script.slice(start));
  return parts;
}

function isSafeDiagnosticSource(command: string): boolean {
  const match = /^([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(command);
  if (!match) {
    return false;
  }
  const name = match[1].toLowerCase();
  const arguments_ = match[2] ?? "";
  if (readOnlyPowerShellCommands.has(name)) {
    return /^[A-Za-z0-9_.\s,:='"\/\\-]*$/.test(arguments_);
  }
  return isSafeNativeDiagnosticCommand(command);
}

function isSafeDiagnosticPipelineStage(command: string): boolean {
  if (/^Where-Object\s+/i.test(command)) {
    return /^Where-Object\s+\{\s*\$_\.[A-Za-z_][\w]*\s+-(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains)\s+(?:-?\d+(?:\.\d+)?|\$true|\$false|\$null|'[^'`]*'|"[^"`]*"|[A-Za-z0-9_.\\/-]+)\s*\}$/i.test(command);
  }
  if (/^Select-Object(?:\s|$)/i.test(command)) {
    const properties = command.replace(/^Select-Object\s*/i, "").replace(/^-Property\s+/i, "").trim();
    return isSafeDiagnosticPropertyList(properties);
  }
  if (/^Format-(?:List|Table)(?:\s|$)/i.test(command)) {
    const match = /^Format-(?:List|Table)(?:\s+([\s\S]*))?$/i.exec(command);
    if (!match) {
      return false;
    }
    let properties = (match[1] ?? "").trim();
    if (/^-AutoSize$/i.test(properties)) {
      return true;
    }
    properties = properties.replace(/^-Property\s+/i, "");
    if (/\s+-AutoSize$/i.test(properties)) {
      properties = properties.replace(/\s+-AutoSize$/i, "");
    }
    return !properties || isSafeDiagnosticPropertyList(properties);
  }
  if (/^ConvertTo-Json(?:\s|$)/i.test(command)) {
    return /^ConvertTo-Json(?:\s+-Depth\s+\d+)?(?:\s+-Compress)?$/i.test(command);
  }
  return false;
}

function isSafeDiagnosticPropertyList(value: string): boolean {
  if (!value) {
    return false;
  }
  const properties = splitPowerShellTopLevel(value, ",");
  return properties !== undefined
    && properties.length > 0
    && properties.every((property) => {
      const trimmed = property.trim();
      return /^[A-Za-z_][\w.-]*$/.test(trimmed) || isSafeCalculatedProperty(trimmed);
    });
}

function isSafeCalculatedProperty(property: string): boolean {
  const match = /^@\{\s*Name\s*=\s*(['"])([^'"`]{1,80})\1\s*;\s*Expression\s*=\s*\{([\s\S]*)\}\s*\}$/i.exec(property);
  if (!match || !/^[A-Za-z0-9 _().-]+$/.test(match[2])) {
    return false;
  }
  const value = String.raw`(?:\$_\.[A-Za-z_][\w]*|-?\d+(?:\.\d+)?(?:[KMGT]B)?)`;
  const arithmetic = `${value}(?:\\s*[+*/%-]\\s*${value})*`;
  const groupedArithmetic = `(?:${arithmetic}|\\(\\s*${arithmetic}\\s*\\))`;
  const cast = String.raw`(?:\s+-as\s+\[(?:int|double|long|decimal)\])?`;
  const arithmeticExpression = new RegExp(`^\\s*${groupedArithmetic}${cast}\\s*$`, "i");
  const roundExpression = new RegExp(
    `^\\s*\\[math\\]::Round\\(\\s*${arithmetic}(?:,\\s*\\d+)?\\s*\\)${cast}\\s*$`,
    "i"
  );
  const expression = match[3];
  return arithmeticExpression.test(expression) || roundExpression.test(expression);
}

function isSafeNativeDiagnosticCommand(command: string): boolean {
  const normalized = command.trim();
  if (/^nvidia-smi(?:\s+(?:--query-gpu=[A-Za-z0-9_.,-]+|--format=(?:csv(?:,noheader)?(?:,nounits)?|noheader|nounits)|--id=\d+))*$/i.test(normalized)) {
    return true;
  }
  if (/^systeminfo(?:\s+\/fo\s+(?:table|list|csv))?$/i.test(normalized)) {
    return true;
  }
  return /^wmic\s+(?:path\s+[A-Za-z][\w]*|[A-Za-z][\w]*)\s+get\s+[A-Za-z][\w]*(?:\s*,\s*[A-Za-z][\w]*)*(?:\s+\/format:(?:list|table|csv))?$/i.test(normalized);
}

async function executeExternalCommand(
  command: string,
  cwd: string,
  program: string,
  args: string[]
): Promise<{ command: string; cwd: string; stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(program, args, {
      cwd,
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 256_000
    });
    return { command, cwd, stdout, stderr, exitCode: 0 };
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "number") {
      const processError = error as Error & { code: number; stdout?: string; stderr?: string };
      return {
        command,
        cwd,
        stdout: processError.stdout ?? "",
        stderr: processError.stderr ?? processError.message,
        exitCode: processError.code
      };
    }
    throw error;
  }
}

async function listDirectoryCommand(
  command: string,
  arguments_: string[],
  cwd: string
): Promise<{ command: string; cwd: string; stdout: string; stderr: string; exitCode: number }> {
  let directory = cwd;
  if (arguments_.length > 0) {
    if (arguments_.length === 2 && ["-path", "-literalpath"].includes(arguments_[0].toLowerCase())) {
      directory = path.resolve(cwd, arguments_[1]);
    } else if (arguments_.length === 1 && !arguments_[0].startsWith("-")) {
      directory = path.resolve(cwd, arguments_[0]);
    } else {
      throw new Error("dir/Get-ChildItem accepts only an optional directory path.");
    }
  }
  const names = await readdir(directory);
  return { command, cwd, stdout: `${names.join("\n")}${names.length ? "\n" : ""}`, stderr: "", exitCode: 0 };
}

function tokenizeCommand(command: string): string[] | undefined {
  const result: string[] = [];
  let token = "";
  let quote: "'" | "\"" | undefined;
  for (const character of command) {
    if (quote) {
      if (character === quote) {
        quote = undefined;
      } else {
        token += character;
      }
    } else if (character === "'" || character === "\"") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (token) {
        result.push(token);
        token = "";
      }
    } else {
      token += character;
    }
  }
  if (quote) {
    return undefined;
  }
  if (token) {
    result.push(token);
  }
  return result.length > 0 ? result : undefined;
}
