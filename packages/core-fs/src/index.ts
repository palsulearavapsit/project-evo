import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, mkdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { z } from "zod";

const execFile = promisify(execFileCallback);
const MAX_DOCUMENT_BYTES = 20_000_000;
const MAX_DOCUMENT_TEXT_LENGTH = 200_000;
const MAX_SEARCH_RESULTS = 100;
const MAX_SEARCH_ENTRIES = 10_000;

export const fsMkdirSchema = z.object({
  path: z.string().min(1).describe("Directory path to create")
});

export const fsWriteSchema = z.object({
  path: z.string().min(1).describe("File path to write"),
  content: z.string().describe("Text content to write")
});

export const fsWriteDocxSchema = z.object({
  path: z.string().min(1).describe("Destination .docx file path"),
  title: z.string().optional().describe("Optional document title"),
  content: z.string().describe("Document body text")
});

export const fsReadSchema = z.object({
  path: z.string().min(1).describe("File path to read")
});

export const fsListSchema = z.object({
  path: z.string().min(1).describe("Directory path to list")
});

export const fsFindSchema = z.object({
  query: z.string().max(256).default("").describe("Case-insensitive filename text to search for"),
  extension: z.string().max(20).optional().describe("Optional file extension, with or without a leading dot"),
  directory: z.string().min(1).optional().describe("Search root: the current directory, Desktop, Documents, or Downloads")
});

export const fsReadDocSchema = z.object({
  path: z.string().min(1).describe("Path to a .txt, .md, .csv, or .pdf document")
});

export interface JournalOptions {
  journalDirectory?: string;
}

export interface DocxWriteOptions extends JournalOptions {
  title?: string;
}

export interface UserDirectoryRoots {
  home: string;
  desktop: string;
  documents: string;
  downloads: string;
  cwd: string;
}

export interface UserPathOptions {
  home?: string;
  cwd?: string;
  oneDrive?: string;
  userProfile?: string;
  platform?: NodeJS.Platform;
  roots?: UserDirectoryRoots;
}

export function sanitizePathComponent(component: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") {
    return component;
  }
  const sanitized = component.replace(/[<>:"|?*]/g, "").replace(/[. ]+$/g, "");
  if (!sanitized) {
    throw new Error(`Path component ${JSON.stringify(component)} is invalid on Windows after sanitization.`);
  }
  return sanitized;
}

export async function resolveUserDirectoryRoots(options: UserPathOptions = {}): Promise<UserDirectoryRoots> {
  const home = path.resolve(options.home ?? os.homedir());
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const platform = options.platform ?? process.platform;
  const oneDrive = options.oneDrive ?? process.env.OneDrive;
  const userProfile = options.userProfile ?? process.env.USERPROFILE;
  const resolveDirectory = async (name: "Desktop" | "Documents" | "Downloads"): Promise<string> => {
    if (platform === "win32") {
      const candidates = [
        oneDrive ? path.join(oneDrive, name) : "",
        userProfile ? path.join(userProfile, name) : "",
        path.join(home, name)
      ].filter(Boolean);
      for (const candidate of candidates) {
        if (await isDirectory(candidate)) {
          return path.resolve(candidate);
        }
      }
      return path.resolve(candidates[0] ?? path.join(home, name));
    }
    if (platform === "linux") {
      const directoryId = name === "Desktop" ? "DESKTOP" : name === "Documents" ? "DOCUMENTS" : "DOWNLOAD";
      try {
        const { stdout } = await execFile("xdg-user-dir", [directoryId], { timeout: 1_000 });
        if (stdout.trim()) {
          return path.resolve(stdout.trim());
        }
      } catch {
        // Fall back to the conventional home directory when XDG lookup is unavailable.
      }
    }
    return path.join(home, name);
  };
  const [desktop, documents, downloads] = await Promise.all([
    resolveDirectory("Desktop"),
    resolveDirectory("Documents"),
    resolveDirectory("Downloads")
  ]);
  return { home, desktop, documents, downloads, cwd };
}

export async function resolveUserPath(filePath: string, options: UserPathOptions = {}): Promise<string> {
  const value = filePath;
  if (!value.trim()) {
    throw new Error("A filesystem path cannot be empty.");
  }
  const home = path.resolve(options.home ?? os.homedir());
  let resolvedPath: string;
  if (value === "~") {
    resolvedPath = home;
  } else if (/^~[\\/]/.test(value)) {
    resolvedPath = path.resolve(home, value.slice(2));
  } else {
    const knownDirectory = /^(desktop|documents|downloads)(?:[\\/](.*))?$/i.exec(value);
    if (knownDirectory) {
      const roots = options.roots ?? await resolveUserDirectoryRoots(options);
      const rootName = knownDirectory[1].toLowerCase() as "desktop" | "documents" | "downloads";
      resolvedPath = path.resolve(roots[rootName], knownDirectory[2] ?? "");
    } else {
      const herePath = /^here(?:[\\/](.*))?$/i.exec(value);
      resolvedPath = herePath
        ? path.resolve(options.cwd ?? process.cwd(), herePath[1] ?? "")
        : path.resolve(options.cwd ?? process.cwd(), value);
    }
  }
  return sanitizeResolvedPath(resolvedPath, options.platform ?? process.platform);
}

export async function makeDirectory(directoryPath: string): Promise<{ path: string; created: boolean }> {
  const resolvedPath = await resolveUserPath(directoryPath);
  let existed = false;
  try {
    const existing = await stat(resolvedPath);
    if (!existing.isDirectory()) {
      throw new Error(`Path exists and is not a directory: ${resolvedPath}`);
    }
    existed = true;
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }

  await mkdir(resolvedPath, { recursive: true });
  const verified = await stat(resolvedPath);
  if (!verified.isDirectory()) {
    throw new Error(`Directory creation could not be verified: ${resolvedPath}`);
  }
  return { path: resolvedPath, created: !existed };
}

export async function writeTextFile(
  filePath: string,
  content: string,
  allowOverwrite: boolean,
  options: JournalOptions = {}
): Promise<{ path: string; bytes: number; verified: boolean }> {
  const resolvedPath = await resolveUserPath(filePath);
  if (path.extname(resolvedPath).toLowerCase() === ".docx") {
    return writeDocxFile(resolvedPath, content, allowOverwrite, options);
  }
  await mkdir(path.dirname(resolvedPath), { recursive: true });
  await backupExistingFile(resolvedPath, allowOverwrite, options.journalDirectory);
  await writeFile(resolvedPath, content, { encoding: "utf8", flag: allowOverwrite ? "w" : "wx" });
  const result = await stat(resolvedPath);
  if (!result.isFile() || result.size !== Buffer.byteLength(content, "utf8")) {
    throw new Error(`File write could not be verified: ${resolvedPath}`);
  }
  return { path: resolvedPath, bytes: result.size, verified: true };
}

export async function writeDocxFile(
  filePath: string,
  content: string,
  allowOverwrite: boolean,
  options: DocxWriteOptions = {}
): Promise<{ path: string; bytes: number; verified: boolean }> {
  const resolvedPath = await resolveUserPath(filePath);
  if (path.extname(resolvedPath).toLowerCase() !== ".docx") {
    throw new Error("Word documents must use the .docx extension.");
  }

  const children: Paragraph[] = [];
  if (options.title) {
    children.push(new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun(options.title)]
    }));
  }
  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    children.push(new Paragraph({ children: [new TextRun(line)] }));
  }
  const document = new Document({ sections: [{ children }] });
  const documentBuffer = await Packer.toBuffer(document);

  await mkdir(path.dirname(resolvedPath), { recursive: true });
  await backupExistingFile(resolvedPath, allowOverwrite, options.journalDirectory);
  await writeFile(resolvedPath, documentBuffer, { flag: allowOverwrite ? "w" : "wx" });
  const result = await stat(resolvedPath);
  if (!result.isFile() || result.size !== documentBuffer.length) {
    throw new Error(`Word document write could not be verified: ${resolvedPath}`);
  }
  return { path: resolvedPath, bytes: result.size, verified: true };
}

export async function undoLastWrite(
  options: JournalOptions = {}
): Promise<{ path: string; restored: boolean } | undefined> {
  const journalDirectory = options.journalDirectory ?? getJournalDirectory();
  let entries: string[];
  try {
    entries = await readdir(journalDirectory);
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
  const journalFiles = entries.filter((entry) => /^[0-9a-f-]{36}\.json$/i.test(entry));
  if (journalFiles.length === 0) {
    return undefined;
  }

  const records = await Promise.all(journalFiles.map(async (fileName) => {
    const text = await readFile(path.join(journalDirectory, fileName), "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`Invalid undo journal entry ${fileName}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const record = z.object({
      id: z.string().uuid(),
      targetPath: z.string().min(1),
      sequence: z.number().int().positive(),
      createdAt: z.number().finite()
    }).safeParse(parsed);
    if (!record.success || fileName !== `${record.data.id}.json`) {
      throw new Error(`Invalid undo journal entry ${fileName}.`);
    }
    return record.data;
  }));
  records.sort((left, right) => right.sequence - left.sequence || right.createdAt - left.createdAt);
  const latest = records[0];
  const backupPath = path.join(journalDirectory, `${latest.id}.bak`);
  const backupContents = await readFile(backupPath);
  await mkdir(path.dirname(latest.targetPath), { recursive: true });
  await writeFile(latest.targetPath, backupContents);
  const restoredStats = await stat(latest.targetPath);
  if (!restoredStats.isFile() || restoredStats.size !== backupContents.length) {
    throw new Error(`Undo could not be verified: ${latest.targetPath}`);
  }
  await unlink(path.join(journalDirectory, `${latest.id}.json`));
  await unlink(backupPath);
  return { path: latest.targetPath, restored: true };
}

export async function readTextFile(filePath: string): Promise<{ path: string; content: string }> {
  const resolvedPath = await resolveUserPath(filePath);
  const fileStats = await stat(resolvedPath);
  if (!fileStats.isFile()) {
    throw new Error(`Path is not a file: ${resolvedPath}`);
  }
  if (fileStats.size > 1_000_000) {
    throw new Error("Refusing to read files larger than 1 MB.");
  }
  return { path: resolvedPath, content: await readFile(resolvedPath, "utf8") };
}

export async function findFiles(input: z.infer<typeof fsFindSchema>): Promise<{
  directory: string;
  matches: Array<{ path: string; name: string; type: "file" | "directory" }>;
  truncated: boolean;
}> {
  const args = fsFindSchema.parse(input);
  const query = args.query.trim().toLocaleLowerCase();
  const extension = args.extension?.trim().toLocaleLowerCase().replace(/^\./, "");
  if (!query && !extension) {
    throw new Error("Provide a filename query, an extension, or both.");
  }

  const roots = await resolveUserDirectoryRoots();
  const requestedDirectory = await resolveUserPath(args.directory ?? process.cwd(), { roots });
  const resolvedRoots = await Promise.all([roots.cwd, roots.desktop, roots.documents, roots.downloads].map(async (root) => {
    try {
      return await realpath(root);
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }));
  const directory = await realpath(requestedDirectory);
  if (!resolvedRoots.some((root) => root !== undefined && isWithinDirectory(root, directory))) {
    throw new Error("Search is limited to the current directory, Desktop, Documents, or Downloads.");
  }
  const matches: Array<{ path: string; name: string; type: "file" | "directory" }> = [];
  let scannedEntries = 0;
  let truncated = false;

  async function visit(current: string, depth: number): Promise<void> {
    if (truncated) {
      return;
    }
    if (depth > 12) {
      truncated = true;
      return;
    }
    const children = await readdir(current, { withFileTypes: true });
    for (const child of children) {
      scannedEntries += 1;
      if (scannedEntries > MAX_SEARCH_ENTRIES || matches.length >= MAX_SEARCH_RESULTS) {
        truncated = true;
        return;
      }
      const childPath = path.join(current, child.name);
      const isFile = child.isFile();
      const isDirectory = child.isDirectory();
      const extensionMatches = !extension || (isFile && path.extname(child.name).slice(1).toLocaleLowerCase() === extension);
      const nameMatches = !query || child.name.toLocaleLowerCase().includes(query);
      if ((isFile || isDirectory) && extensionMatches && nameMatches) {
        matches.push({ path: childPath, name: child.name, type: isFile ? "file" : "directory" });
      }
      if (isDirectory && child.name !== "node_modules" && child.name !== ".git") {
        await visit(childPath, depth + 1);
        if (truncated) {
          return;
        }
      }
    }
  }

  await visit(directory, 0);
  return { directory, matches, truncated };
}

export async function readDocument(filePath: string): Promise<{
  path: string;
  format: "txt" | "md" | "csv" | "pdf";
  text: string;
  truncated: boolean;
}> {
  const resolvedPath = await resolveUserPath(filePath);
  const parsedFormat = z.enum(["txt", "md", "csv", "pdf"]).safeParse(path.extname(resolvedPath).slice(1).toLowerCase());
  if (!parsedFormat.success) {
    throw new Error("Only .txt, .md, .csv, and .pdf documents can be read.");
  }
  const format = parsedFormat.data;
  const fileStats = await stat(resolvedPath);
  if (!fileStats.isFile()) {
    throw new Error(`Path is not a file: ${resolvedPath}`);
  }
  if (fileStats.size > MAX_DOCUMENT_BYTES) {
    throw new Error("Refusing to read documents larger than 20 MB.");
  }

  let text: string;
  if (format === "pdf") {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: await readFile(resolvedPath) });
    try {
      text = (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  } else {
    text = await readFile(resolvedPath, "utf8");
  }
  return {
    path: resolvedPath,
    format,
    text: text.slice(0, MAX_DOCUMENT_TEXT_LENGTH),
    truncated: text.length > MAX_DOCUMENT_TEXT_LENGTH
  };
}

export async function listDirectory(directoryPath: string): Promise<{
  path: string;
  entries: Array<{ name: string; type: "file" | "directory" | "other" }>;
}> {
  const resolvedPath = await resolveUserPath(directoryPath);
  const entries = await readdir(resolvedPath, { withFileTypes: true });
  return {
    path: resolvedPath,
    entries: entries
      .map((entry) => ({
        name: entry.name,
        type: entry.isFile() ? "file" as const : entry.isDirectory() ? "directory" as const : "other" as const
      }))
      .sort((left, right) => left.name.localeCompare(right.name))
  };
}

function getJournalDirectory(): string {
  return path.join(os.homedir(), ".evo", "journal");
}

async function recordBackup(
  targetPath: string,
  contents: Buffer,
  journalDirectory = getJournalDirectory()
): Promise<void> {
  const id = randomUUID();
  await mkdir(journalDirectory, { recursive: true });
  const statePath = path.join(journalDirectory, "journal-state.json");
  let sequence = 0;
  try {
    const state: unknown = JSON.parse(await readFile(statePath, "utf8"));
    const parsedState = z.object({ sequence: z.number().int().nonnegative() }).safeParse(state);
    if (!parsedState.success) {
      throw new Error(`Invalid undo journal state: ${parsedState.error.message}`);
    }
    sequence = parsedState.data.sequence;
  } catch (error) {
    if (!isNotFound(error)) {
      if (error instanceof SyntaxError) {
        throw new Error(`Invalid undo journal state: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }
  sequence += 1;
  await writeFile(statePath, `${JSON.stringify({ sequence })}\n`, "utf8");
  await writeFile(path.join(journalDirectory, `${id}.bak`), contents, { flag: "wx" });
  await writeFile(path.join(journalDirectory, `${id}.json`), JSON.stringify({
    id,
    targetPath,
    sequence,
    createdAt: Date.now()
  }), { encoding: "utf8", flag: "wx" });
}

async function backupExistingFile(
  targetPath: string,
  allowOverwrite: boolean,
  journalDirectory?: string
): Promise<void> {
  if (!allowOverwrite) {
    return;
  }
  let previousContents: Buffer | undefined;
  try {
    const previousStats = await stat(targetPath);
    if (previousStats.isFile()) {
      previousContents = await readFile(targetPath);
    }
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
  if (previousContents) {
    await recordBackup(targetPath, previousContents, journalDirectory);
  }
}

function isWithinDirectory(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function sanitizeResolvedPath(resolvedPath: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") {
    return resolvedPath;
  }
  const root = path.parse(resolvedPath).root;
  const components = resolvedPath
    .slice(root.length)
    .split(path.sep)
    .filter(Boolean)
    .map((component) => sanitizePathComponent(component, platform));
  return components.length ? path.join(root, ...components) : root;
}

async function isDirectory(directoryPath: string): Promise<boolean> {
  try {
    return (await stat(directoryPath)).isDirectory();
  } catch (error) {
    if (isOptionalDirectoryError(error)) {
      return false;
    }
    throw error;
  }
}

function isOptionalDirectoryError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "code" in error
    && ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(String(error.code));
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
