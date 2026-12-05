import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright";
import { defineEvoPackage, z } from "../../core/src/index.js";

const MAX_EXTRACTED_OUTPUT_LENGTH = 2_500;
const MAX_EXTRACTED_TEXT_LENGTH = 1_800;
const MAX_EXTRACTED_LINKS = 10;
const MAX_EXTRACTED_INTERACTIVE_ELEMENTS = 12;
const MAX_EXTRACTED_HEADINGS = 5;
const MAX_OPEN_PREVIEW_LENGTH = 500;
const MAX_OPEN_PREVIEW_LINKS = 3;
const MAX_RESOURCE_BYTES = 50_000_000;
const INTERACTIVE_SELECTOR = [
  "input",
  "textarea",
  "button",
  "a",
  "select",
  "[role='button']",
  "[role='combobox']",
  "[aria-label]",
  "[contenteditable='true']"
].join(",");

export interface LoginPageSignals {
  passwordField: boolean;
  loginUrl: boolean;
  loginText: boolean;
  accountField: boolean;
  oauthPrompt: boolean;
  captchaChallenge: boolean;
}

interface InteractiveElementSnapshot {
  index: number;
  tag: string;
  role: string;
  label: string;
  placeholder: string;
  text: string;
  type: string;
  href: string;
}

interface PageSnapshot {
  headings: string[];
  text: string;
  interactiveElements: InteractiveElementSnapshot[];
  links: Array<{ index: number; text: string; url: string }>;
}

export function classifyLoginWall(signals: LoginPageSignals): string | undefined {
  if (signals.captchaChallenge) {
    return "A CAPTCHA or human-verification challenge is visible.";
  }
  if (signals.passwordField) {
    return "A password sign-in field is visible.";
  }
  if (signals.oauthPrompt || (signals.loginText && (signals.loginUrl || signals.accountField))) {
    return "A login, OAuth, or single-sign-on prompt is visible.";
  }
  return undefined;
}

export function formatInteractiveElements(elements: InteractiveElementSnapshot[]): string {
  const formatted = elements.map((element) => {
    const type = element.tag === "input"
      ? "input"
      : element.role === "button" ? "button"
        : element.role === "combobox" ? "combobox" : element.tag;
    const label = element.label || element.placeholder || element.text || "unlabeled";
    return `[${element.index}] ${type} ${JSON.stringify(label)}`;
  });
  return `Interactive elements (use the number as target): ${formatted.length ? formatted.join(" | ") : "(none visible)"}`;
}

export function formatBrowserTargetError(
  target: string | number | undefined,
  reason: string,
  elements: InteractiveElementSnapshot[]
): string {
  const targetDescription = target === undefined ? "(missing)" : JSON.stringify(target);
  return `Could not match browser target ${targetDescription}: ${reason}. ${formatInteractiveElements(elements)}`;
}

let browserContext: BrowserContext | undefined;
let activePage: Page | undefined;
let promptForLogin: ((message: string) => Promise<string>) | undefined;

export function getBrowserProfileDirectory(
  options: { home?: string; configuredDirectory?: string } = {}
): string {
  const configuredDirectory = options.configuredDirectory ?? process.env.EVO_BROWSER_PROFILE_DIR;
  return path.resolve(configuredDirectory?.trim() || path.join(options.home ?? os.homedir(), ".evo", "browser-profile"));
}

export async function launchVisibleBrowserContext(
  profileDirectory: string,
  launch: typeof chromium.launchPersistentContext = chromium.launchPersistentContext.bind(chromium),
  runtime: { platform: NodeJS.Platform; userId?: number } = {
    platform: process.platform,
    userId: typeof process.getuid === "function" ? process.getuid() : undefined
  }
): Promise<BrowserContext> {
  const failures: string[] = [];
  for (const channel of ["chrome", "msedge", undefined]) {
    try {
      return await launch(profileDirectory, {
        headless: false,
        acceptDownloads: true,
        ignoreDefaultArgs: ["--no-sandbox"],
        ...(runtime.platform === "linux" && runtime.userId === 0 ? { args: ["--no-sandbox"] } : {}),
        ...(channel ? { channel } : {})
      });
    } catch (error) {
      failures.push(`${channel ?? "bundled Chromium"}: ${errorMessage(error)}`);
      if (channel && !isBrowserChannelUnavailable(error)) {
        throw error;
      }
    }
  }
  throw new Error(`Could not launch a visible browser with the persistent profile. ${failures.join(" | ")}`);
}

export function setBrowserLoginPrompt(prompt: (message: string) => Promise<string>): void {
  promptForLogin = prompt;
}

export async function closeBrowserSession(): Promise<void> {
  const context = browserContext;
  browserContext = undefined;
  activePage = undefined;
  await closePersistentBrowserContext(context);
}

export async function closePersistentBrowserContext(context: BrowserContext | undefined): Promise<void> {
  await context?.close();
}

export async function getOrCreateVisiblePage(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? context.newPage();
}

export async function createBrowserOpenResult(page: Page, humanHelpRequested: boolean): Promise<{
  url: string;
  finalUrl: string;
  title: string;
  pagePreview: {
    headings: string[];
    text: string;
    links: Array<{ index: number; text: string; url: string }>;
  };
  humanHelpRequested: boolean;
  nextStepGuidance: string;
}> {
  const [title, snapshot] = await Promise.all([page.title(), extractPageSnapshot(page)]);
  const finalUrl = page.url();
  return {
    url: finalUrl,
    finalUrl,
    title,
    pagePreview: {
      headings: snapshot.headings.slice(0, 3),
      text: snapshot.text.slice(0, MAX_OPEN_PREVIEW_LENGTH),
      links: snapshot.links.slice(0, MAX_OPEN_PREVIEW_LINKS)
    },
    humanHelpRequested,
    nextStepGuidance: "Continue the request; use browser_extract_page for details and complete all requested actions, including file saves, before responding."
  };
}

export function formatBrowserPageExtraction(url: string, title: string, snapshot: PageSnapshot): {
  interactiveElementsText: string;
  url: string;
  title: string;
  headings: string[];
  text: string;
  truncated: boolean;
  interactiveElements: InteractiveElementSnapshot[];
  interactiveElementsTruncated: boolean;
  links: Array<{ index: number; text: string; url: string }>;
  linksTruncated: boolean;
} {
  const normalizedText = snapshot.text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  const text = normalizedText.slice(0, MAX_EXTRACTED_TEXT_LENGTH);
  const interactiveElements = snapshot.interactiveElements
    .slice(0, MAX_EXTRACTED_INTERACTIVE_ELEMENTS)
    .map((element) => ({
      ...element,
      label: element.label.slice(0, 100),
      placeholder: element.placeholder.slice(0, 100),
      text: element.text.slice(0, 120),
      href: element.href.slice(0, 200)
    }));
  const allLinks = deduplicateLinks(snapshot.links);
  const usefulLinks = allLinks.filter((link) => link.text.trim().length >= 16 && !isNoisyPageLink(link));
  const selectedLinks = usefulLinks.length ? usefulLinks : allLinks.filter((link) => !isNoisyPageLink(link));
  const links = selectedLinks.slice(0, MAX_EXTRACTED_LINKS).map((link) => ({
    ...link,
    text: link.text.replace(/\s+/g, " ").trim().slice(0, 100),
    url: link.url.slice(0, 200)
  }));
  const output = {
    interactiveElementsText: formatInteractiveElements(interactiveElements),
    url: url.slice(0, 300),
    title: title.slice(0, 160),
    headings: snapshot.headings.slice(0, MAX_EXTRACTED_HEADINGS).map((heading) => heading.slice(0, 100)),
    text,
    truncated: normalizedText.length > text.length,
    interactiveElements,
    interactiveElementsTruncated: snapshot.interactiveElements.length > interactiveElements.length,
    links,
    linksTruncated: selectedLinks.length > links.length
  };
  while (JSON.stringify(output).length > MAX_EXTRACTED_OUTPUT_LENGTH) {
    const excess = JSON.stringify(output).length - MAX_EXTRACTED_OUTPUT_LENGTH;
    if (output.interactiveElements.length > 0) {
      output.interactiveElements.pop();
      output.interactiveElementsTruncated = true;
      output.interactiveElementsText = formatInteractiveElements(output.interactiveElements);
    } else if (output.headings.length > 0) {
      output.headings.pop();
    } else if (output.links.length > 0) {
      output.links.pop();
      output.linksTruncated = true;
    } else if (output.text.length > 0) {
      output.text = output.text.slice(0, Math.max(0, output.text.length - excess - 1));
      output.truncated = true;
    } else if (output.title.length > 0) {
      output.title = output.title.slice(0, Math.max(0, output.title.length - excess - 1));
    } else {
      output.url = output.url.slice(0, Math.max(0, output.url.length - excess - 1));
    }
  }
  return output;
}

function deduplicateLinks(links: PageSnapshot["links"]): PageSnapshot["links"] {
  const seen = new Set<string>();
  return links.filter((link) => {
    let key = link.url.trim();
    try {
      const parsed = new URL(key);
      parsed.hash = "";
      if (parsed.pathname.length > 1) {
        parsed.pathname = parsed.pathname.replace(/\/+$/, "");
      }
      key = parsed.href;
    } catch {
      key = key.toLocaleLowerCase();
    }
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function isNoisyPageLink(link: PageSnapshot["links"][number]): boolean {
  const noisyLabels = /^(?:home|menu|about|contact|privacy(?: policy)?|terms(?: of (?:use|service))?|cookies?|careers|login|log in|sign in|sign up|subscribe|newsletter|sitemap|accessibility|skip to content|back to top|read more|learn more)$/i;
  if (noisyLabels.test(link.text.trim().replace(/\s+/g, " "))) {
    return true;
  }
  try {
    const pathSegments = new URL(link.url).pathname.toLowerCase().split("/").filter(Boolean);
    return pathSegments.some((segment) => /^(?:about|contact|privacy|terms|cookies?|careers|login|sign[-_]?in|sign[-_]?up|subscribe|newsletter|sitemap|accessibility)$/.test(segment));
  } catch {
    return false;
  }
}

export const browserPackage = defineEvoPackage({
  name: "@project-evo/browser",
  version: "0.4.0",
  description: "Human-supervised visible browser tools for studying authorized course material.",
  tools: [
    {
      name: "browser_open_visible",
      description: "Open a visible browser page, return a concise page preview, and continue the user's remaining requested steps.",
      tier: 2,
      parameters: z.object({
        url: z.string().url().describe("HTTP or HTTPS URL to open in visible Chromium")
      }),
      execute: async ({ url }: { url: string }) => {
        const parsedUrl = new URL(url);
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
          throw new Error("The visible browser only opens HTTP and HTTPS URLs.");
        }
        if (!browserContext) {
          const profileDirectory = getBrowserProfileDirectory();
          await mkdir(profileDirectory, { recursive: true });
          browserContext = await launchVisibleBrowserContext(profileDirectory);
          const context = browserContext;
          context.on("close", () => {
            if (browserContext === context) {
              browserContext = undefined;
              activePage = undefined;
            }
          });
        }
        if (!activePage || activePage.isClosed()) {
          activePage = await getOrCreateVisiblePage(browserContext);
        }
        if (!activePage || !browserContext) {
          throw new Error("Could not initialize the visible browser session.");
        }
        await activePage.goto(parsedUrl.href, { waitUntil: "domcontentloaded" });
        const humanHelpReason = await detectLoginWall(activePage);
        if (humanHelpReason) {
          await requestHumanHelp(humanHelpReason);
        }
        return createBrowserOpenResult(activePage, Boolean(humanHelpReason));
      }
    },
    {
      name: "browser_extract_page",
      description: "Return a compact page text snapshot, descriptive top links, and a bounded numbered interactive-element list.",
      tier: 1,
      parameters: z.object({}),
      execute: async () => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        const title = await page.title();
        const extracted = await extractPageSnapshot(page);
        return formatBrowserPageExtraction(page.url(), title, extracted);
      }
    },
    {
      name: "browser_request_human_help",
      description: "Pause and ask the user to perform a necessary manual browser step.",
      tier: 1,
      parameters: z.object({
        reason: z.string().min(1).max(500).describe("Why user interaction is needed")
      }),
      execute: async ({ reason }: { reason: string }) => {
        await requestHumanHelp(reason);
        return { helpRequested: true, reason };
      }
    },
    {
      name: "browser_type",
      description: "Focus a visible text input, clear it, type text, and optionally press Enter. If target is omitted, infer a focused or commonly labeled search/origin/destination field; do not copy the text value into target.",
      tier: 2,
      parameters: z.object({
        target: z.union([z.string().min(1), z.number().int().positive()]).optional()
          .describe("Snapshot index, visible label/placeholder/ARIA name, or CSS selector; may be omitted to infer the focused/search/origin/destination field"),
        text: z.string().max(5_000).describe("Text to enter; passwords and 2FA codes must be entered manually"),
        pressEnter: z.boolean().default(false).describe("Press Enter after entering text")
      }),
      execute: async ({ target, text, pressEnter }: {
        target?: string | number;
        text: string;
        pressEnter: boolean;
      }) => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        const targetRepeatsText = typeof target === "string" && target.trim() === text.trim();
        if (targetRepeatsText) {
          throw await createTargetMismatchError(page, target, "Target must identify an element, not repeat the text to enter.");
        }
        let locator: Locator | undefined;
        try {
          if (target === undefined) {
            await extractPageSnapshot(page);
            locator = await resolveFallbackTextInput(page);
          } else {
            locator = await resolveVisibleTarget(page, target, true);
          }
        } catch (error) {
          throw await createTargetMismatchError(page, target, error);
        }
        if (!locator) {
          throw await createTargetMismatchError(page, target, "No focused or commonly labeled text input was found.");
        }
        const fieldType = await locator.getAttribute("type");
        if (fieldType?.toLowerCase() === "password") {
          throw new Error("Password fields must be completed manually in the visible browser.");
        }
        const canType = await locator.evaluate((element) => {
          if (element instanceof HTMLInputElement) {
            return !["password", "hidden", "button", "submit", "reset", "checkbox", "radio", "file"]
              .includes(element.type.toLowerCase());
          }
          return element instanceof HTMLTextAreaElement
            || (element instanceof HTMLElement && element.isContentEditable)
            || element.getAttribute("role") === "textbox"
            || element.getAttribute("role") === "combobox";
        });
        if (!canType) {
          throw await createTargetMismatchError(page, target, "The selected element is not a text input.");
        }
        await locator.click();
        const canFill = await locator.evaluate((element) =>
          (element instanceof HTMLInputElement
            && !["password", "hidden", "button", "submit", "reset", "checkbox", "radio", "file"]
              .includes(element.type.toLowerCase()))
          || element instanceof HTMLTextAreaElement
          || (element instanceof HTMLElement && element.isContentEditable));
        if (canFill) {
          await locator.fill(text);
        } else {
          await locator.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
          await locator.pressSequentially(text);
        }
        if (pressEnter) {
          await locator.press("Enter");
          await activateNewestPage(page);
        }
        await pauseIfHumanGate(getActivePage());
        const resolvedTarget = await locator.getAttribute("data-evo-id")
          ?? await locator.getAttribute("aria-label")
          ?? await locator.getAttribute("placeholder")
          ?? String(target ?? "focused input");
        return { target: resolvedTarget, charactersTyped: text.length, pressedEnter: pressEnter };
      }
    },
    {
      name: "browser_click",
      description: "Click a visible button, tab, dropdown option, or link by snapshot index, label, text, or selector.",
      tier: 2,
      parameters: z.object({
        target: z.union([z.string().min(1), z.number().int().positive()])
          .describe("Snapshot index, visible text/ARIA label, or CSS selector")
      }),
      execute: async ({ target }: { target: string | number }) => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        let locator: Locator;
        try {
          locator = await resolveVisibleTarget(page, target, false);
        } catch (error) {
          throw await createTargetMismatchError(page, target, error);
        }
        await locator.click();
        await activateNewestPage(page);
        await pauseIfHumanGate(getActivePage());
        return { target: String(target), url: getActivePage().url(), title: await getActivePage().title() };
      }
    },
    {
      name: "browser_press_key",
      description: "Send a supported navigation key to the active visible page.",
      tier: 2,
      parameters: z.object({
        key: z.enum(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Space", "Backspace"])
      }),
      execute: async ({ key }: { key: string }) => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        await page.keyboard.press(key);
        await activateNewestPage(page);
        await pauseIfHumanGate(getActivePage());
        return { key, url: getActivePage().url() };
      }
    },
    {
      name: "browser_scroll",
      description: "Scroll the active page to reveal or load dynamic results.",
      tier: 2,
      parameters: z.object({
        direction: z.enum(["up", "down", "left", "right"])
      }),
      execute: async ({ direction }: { direction: "up" | "down" | "left" | "right" }) => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        const distance = Math.round(await page.evaluate(() =>
          Math.max(window.innerHeight, window.innerWidth) * 0.75));
        const deltaX = direction === "left" ? -distance : direction === "right" ? distance : 0;
        const deltaY = direction === "up" ? -distance : direction === "down" ? distance : 0;
        await page.mouse.wheel(deltaX, deltaY);
        await page.waitForTimeout(400);
        await pauseIfHumanGate(getActivePage());
        return { direction, url: getActivePage().url() };
      }
    },
    {
      name: "browser_click_link",
      description: "Click a numbered or named visible link on the active page.",
      tier: 2,
      parameters: z.object({
        linkTextOrIndex: z.union([z.string().min(1), z.number().int().positive()])
          .describe("Displayed link number or visible link text")
      }),
      execute: async ({ linkTextOrIndex }: { linkTextOrIndex: string | number }) => {
        const page = getActivePage();
        await pauseIfHumanGate(page);
        const links = await getVisibleLinks(page);
        const requestedIndex = typeof linkTextOrIndex === "number"
          ? linkTextOrIndex
          : /^\d+$/.test(linkTextOrIndex.trim()) ? Number(linkTextOrIndex) : undefined;
        const requestedText = typeof linkTextOrIndex === "string" && requestedIndex === undefined
          ? linkTextOrIndex.trim().toLocaleLowerCase()
          : undefined;
        const selected = requestedIndex === undefined
          ? links.find((link) => link.text.toLocaleLowerCase() === requestedText)
            ?? links.find((link) => link.text.toLocaleLowerCase().includes(requestedText ?? ""))
          : links.find((link) => link.evoId === requestedIndex) ?? links[requestedIndex - 1];
        if (!selected) {
          throw new Error(`No visible link matches ${JSON.stringify(linkTextOrIndex)}.`);
        }
        await page.locator("a").nth(selected.domIndex).click();
        await activateNewestPage(page);
        await pauseIfHumanGate(getActivePage());
        return { url: activePage?.url(), title: await activePage?.title() };
      }
    },
    {
      name: "browser_save_resource",
      description: "Save an active-page link or URL as extracted page text or a downloadable file.",
      tier: 2,
      parameters: z.object({
        urlOrText: z.string().min(1).describe("HTTP URL, visible link text, or displayed link number"),
        destDir: z.string().min(1).describe("Local directory in which to save the resource")
      }),
      execute: async ({ urlOrText, destDir }: { urlOrText: string; destDir: string }) => saveResource(urlOrText, destDir)
    }
  ]
});

async function saveResource(urlOrText: string, destDir: string): Promise<{
  path: string;
  bytes: number;
  kind: "text" | "file";
  sourceUrl: string;
}> {
  const page = getActivePage();
  await pauseIfHumanGate(page);
  const links = await getVisibleLinks(page);
  const requestedIndex = /^\d+$/.test(urlOrText.trim()) ? Number(urlOrText.trim()) : undefined;
  const requestedText = urlOrText.trim().toLocaleLowerCase();
  const selected = requestedIndex === undefined
    ? links.find((link) => link.text.toLocaleLowerCase() === requestedText)
      ?? links.find((link) => link.text.toLocaleLowerCase().includes(requestedText))
    : links.find((link) => link.evoId === requestedIndex) ?? links[requestedIndex - 1];
  const resourceUrl = selected?.href ?? urlOrText.trim();
  if (!selected && !URL.canParse(resourceUrl)) {
    throw new Error(`No visible link matches ${JSON.stringify(urlOrText)} and the value is not an absolute URL.`);
  }
  const parsedUrl = new URL(resourceUrl, page.url());
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error("Only HTTP and HTTPS resources can be saved.");
  }
  const context = browserContext;
  if (!context) {
    throw new Error("The visible browser session is not available.");
  }
  const response = await context.request.get(parsedUrl.href, { timeout: 30_000 });
  if (!response.ok()) {
    throw new Error(`Resource request failed (${response.status()} ${response.statusText()}).`);
  }
  const contents = await response.body();
  if (contents.length > MAX_RESOURCE_BYTES) {
    throw new Error("Refusing to save browser resources larger than 50 MB.");
  }
  const contentType = response.headers()["content-type"]?.toLowerCase() ?? "";
  const contentDisposition = response.headers()["content-disposition"] ?? "";
  let output: Buffer | string = contents;
  let kind: "text" | "file" = "file";
  let fileName = getResourceFileName(parsedUrl, contentDisposition, contentType);
  if (contentType.includes("text/html")) {
    const textPage = await context.newPage();
    try {
      await textPage.goto(parsedUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const humanHelpReason = await detectLoginWall(textPage);
      if (humanHelpReason) {
        await requestHumanHelp(humanHelpReason);
        await textPage.goto(parsedUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
      }
      output = await textPage.locator("body").innerText({ timeout: 10_000 });
    } finally {
      await textPage.close();
    }
    fileName = `${path.parse(fileName).name || "page"}.txt`;
    kind = "text";
  } else if (contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml")) {
    output = contents.toString("utf8");
    kind = "text";
  }

  const outputDirectory = path.resolve(destDir);
  const outputPath = path.join(outputDirectory, fileName);
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(outputPath, output, { flag: "wx" });
  const bytes = Buffer.byteLength(output);
  return { path: outputPath, bytes, kind, sourceUrl: parsedUrl.href };
}

function getResourceFileName(url: URL, contentDisposition: string, contentType: string): string {
  const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition)?.[1];
  const plainName = /filename="?([^";]+)"?/i.exec(contentDisposition)?.[1];
  let candidate = encodedName ? decodeURIComponent(encodedName) : plainName;
  if (!candidate) {
    candidate = path.posix.basename(url.pathname) || "resource";
  }
  if (!path.extname(candidate) && contentType.includes("application/pdf")) {
    candidate += ".pdf";
  }
  const fileName = path.basename(candidate.replace(/\\/g, "/")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return fileName && fileName !== "." && fileName !== ".." ? fileName : "resource";
}

function getActivePage(): Page {
  if (!browserContext || !activePage || activePage.isClosed()) {
    throw new Error("No active visible browser page. Open a URL with browser_open_visible first.");
  }
  return activePage;
}

function isBrowserChannelUnavailable(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /distribution .* is not found|executable.*(?:does not exist|not found)|browser.*not installed/i.test(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function extractPageSnapshot(page: Page): Promise<PageSnapshot> {
  return page.evaluate((selector): PageSnapshot => {
    const visible = (element: Element): boolean => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const disabled = element.getAttribute("aria-disabled") === "true"
        || (element instanceof HTMLButtonElement && element.disabled)
        || (element instanceof HTMLInputElement && element.disabled)
        || (element instanceof HTMLSelectElement && element.disabled)
        || (element instanceof HTMLTextAreaElement && element.disabled);
      return !disabled && style.visibility !== "hidden" && style.display !== "none"
        && rect.width > 0 && rect.height > 0;
    };
    document.querySelectorAll("[data-evo-id]").forEach((element) => element.removeAttribute("data-evo-id"));
    const headings = [...document.querySelectorAll("h1, h2, h3")]
      .filter(visible)
      .map((heading) => heading.textContent?.trim() ?? "")
      .filter(Boolean);
    const interactiveElements = [...document.querySelectorAll(selector)]
      .filter((element) => visible(element)
        && !(element instanceof HTMLAnchorElement
          && element.closest("nav, header, footer, [role='navigation'], [role='contentinfo'], [aria-label*='breadcrumb' i]")))
      .map((element, index) => {
      const id = String(index + 1);
      element.setAttribute("data-evo-id", id);
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((labelId) => document.getElementById(labelId)?.textContent?.trim() ?? "")
        .filter(Boolean)
        .join(" ");
      const labels = element instanceof HTMLInputElement
        || element instanceof HTMLSelectElement
        || element instanceof HTMLTextAreaElement
        ? [...(element.labels ?? [])].map((label) => label.innerText.trim()).filter(Boolean).join(" ")
        : "";
      const elementText = element instanceof HTMLElement
        ? (element.innerText || element.textContent || "").trim()
        : (element.textContent ?? "").trim();
      return {
        index: index + 1,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") ?? element.tagName.toLowerCase(),
        label: element.getAttribute("aria-label") || labelledBy || labels
          || element.getAttribute("placeholder") || element.getAttribute("title") || elementText,
        placeholder: element.getAttribute("placeholder") ?? "",
        text: elementText.slice(0, 300),
        type: element.getAttribute("type") ?? "",
        href: element instanceof HTMLAnchorElement ? element.href : ""
      };
    });
    const links = interactiveElements
      .filter((element) => element.tag === "a" && element.href)
      .map((element) => ({ index: element.index, text: element.text || element.label, url: element.href }));
    const text = (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim();
    return { headings, text, interactiveElements, links };
  }, INTERACTIVE_SELECTOR);
}

async function resolveFallbackTextInput(page: Page): Promise<Locator | undefined> {
  const focused = await findVisibleLocatorOrUndefined(page.locator(":focus"));
  if (focused && await isEnabledTextField(focused)) {
    return focused;
  }

  const candidates = page.locator(
    "input:not([type='password']):not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset']):not([type='checkbox']):not([type='radio']):not([type='file']), [role='combobox']"
  );
  const scored: Array<{ locator: Locator; score: number; index: number }> = [];
  const count = await candidates.count();
  for (let index = 0; index < count; index += 1) {
    const locator = candidates.nth(index);
    if (!(await locator.isVisible()) || !(await isEnabledTextField(locator))) {
      continue;
    }
    const details = await locator.evaluate((element) => {
      const labels = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? [...(element.labels ?? [])].map((label) => label.innerText.trim()).filter(Boolean).join(" ")
        : "";
      return {
        label: element.getAttribute("aria-label")
          || element.getAttribute("placeholder")
          || labels
          || element.getAttribute("name")
          || element.getAttribute("id")
          || "",
        value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
          ? element.value
          : element.textContent ?? ""
      };
    });
    const normalizedLabel = details.label.toLowerCase();
    const commonField = /\b(search|origin|destination|departure|arrival|from|to|where|location)\b/.test(normalizedLabel);
    const score = (details.value.trim() ? 0 : 5)
      + (commonField ? 10 : 0)
      + (/\bsearch\b/.test(normalizedLabel) ? 2 : 0);
    scored.push({ locator, score, index });
  }
  scored.sort((first, second) => second.score - first.score || first.index - second.index);
  return scored[0]?.locator;
}

async function isEnabledTextField(locator: Locator): Promise<boolean> {
  if (!(await locator.isEnabled())) {
    return false;
  }
  return locator.evaluate((element) => {
    if (element instanceof HTMLInputElement) {
      return !["password", "hidden", "button", "submit", "reset", "checkbox", "radio", "file"]
        .includes(element.type.toLowerCase());
    }
    return element instanceof HTMLTextAreaElement
      || (element instanceof HTMLElement && element.isContentEditable)
      || element.getAttribute("role") === "textbox"
      || element.getAttribute("role") === "combobox";
  });
}

async function createTargetMismatchError(page: Page, target: string | number | undefined, reason: unknown): Promise<Error> {
  const snapshot = await extractPageSnapshot(page);
  const reasonDescription = reason instanceof Error ? reason.message : String(reason);
  return new Error(formatBrowserTargetError(target, reasonDescription, snapshot.interactiveElements));
}

async function getVisibleLinks(page: Page): Promise<Array<{
  domIndex: number;
  evoId: number | undefined;
  text: string;
  href: string;
}>> {
  return page.evaluate(() => {
    const visible = (element: Element): boolean => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
    };
    return [...document.querySelectorAll("a")]
      .map((anchor, domIndex) => ({
        domIndex,
        evoId: Number(anchor.getAttribute("data-evo-id")) || undefined,
        text: anchor.innerText.trim() || anchor.getAttribute("aria-label") || "",
        href: (anchor as HTMLAnchorElement).href
      }))
      .filter((link) => Boolean(link.text && link.href && visible(document.querySelectorAll("a")[link.domIndex])));
  });
}

async function detectLoginWall(page: Page): Promise<string | undefined> {
  const signals = await page.evaluate(() => {
    const visible = (element: Element): boolean => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
    };
    const bodyText = document.body?.innerText ?? "";
    const loginText = /\b(sign[\s-]?in|log[\s-]?in|log[\s-]?on|authenticate|authorize|verify your identity)\b/i.test(bodyText);
    const loginUrl = /(?:^|\/)(?:login|signin|sign-in|oauth|authorize|authorization|auth)(?:\/|$)/i.test(location.pathname)
      || /^(?:accounts\.google\.com|login\.microsoftonline\.com)$/i.test(location.hostname);
    const passwordField = [...document.querySelectorAll("input[type='password']")].some(visible);
    const accountField = [...document.querySelectorAll(
      "input[type='email'], input[autocomplete*='username' i], input[name*='user' i], input[id*='email' i]"
    )].some(visible);
    const oauthMention = /\b(single sign[\s-]?on|SSO|OAuth)\b/i.test(bodyText);
    const oauthAction = [...document.querySelectorAll("button, [role='button'], a")].some((element) =>
      visible(element) && /\b(?:sign in|log in|continue with)\s+(?:Google|Microsoft|Apple)\b/i.test(element.textContent ?? ""));
    const oauthPrompt = oauthAction || (oauthMention && (loginUrl || loginText || accountField));
    const captchaElement = [...document.querySelectorAll(
      "iframe[src*='recaptcha'], iframe[src*='hcaptcha'], .g-recaptcha, .h-captcha, [data-sitekey], [class*='captcha' i]"
    )].some(visible);
    const captchaText = /(?:complete|solve|verify|prove)[^.!?\n]{0,80}(?:captcha|human|robot)|(?:captcha|human verification)[^.!?\n]{0,50}(?:challenge|verification|verify)|unusual traffic|automated queries|not a robot/i.test(bodyText);
    return {
      passwordField,
      loginUrl,
      loginText,
      accountField,
      oauthPrompt,
      captchaChallenge: captchaElement || captchaText
    };
  });
  return classifyLoginWall(signals);
}

async function pauseIfHumanGate(page: Page): Promise<void> {
  const reason = await detectLoginWall(page);
  if (reason) {
    await requestHumanHelp(reason);
  }
}

async function requestHumanHelp(reason: string): Promise<void> {
  if (!promptForLogin) {
    throw new Error("The browser human-help prompt is not configured by the interactive CLI.");
  }
  await promptForLogin(
    `Evo needs human help: ${reason}\nResolve it in the visible browser. Never enter passwords or verification codes in this terminal. Press Enter when ready to continue: `
  );
}

async function resolveVisibleTarget(page: Page, target: string | number, forTyping: boolean): Promise<Locator> {
  const value = String(target).trim();
  if (typeof target === "number" || /^\d+$/.test(value)) {
    return findVisibleLocator(page.locator(`[data-evo-id="${value}"]`), value);
  }
  if (value.startsWith("[data-evo-id=") || looksLikeCssSelector(value)) {
    return findVisibleLocator(page.locator(value), value);
  }

  const candidates = forTyping
    ? [
      page.getByPlaceholder(value, { exact: true }),
      page.getByLabel(value, { exact: true }),
      page.getByRole("textbox", { name: value, exact: true }),
      page.getByRole("combobox", { name: value, exact: true }),
      page.getByText(value, { exact: true })
    ]
    : [
      page.getByRole("button", { name: value, exact: true }),
      page.getByRole("tab", { name: value, exact: true }),
      page.getByRole("option", { name: value, exact: true }),
      page.getByRole("combobox", { name: value, exact: true }),
      page.getByRole("link", { name: value, exact: true }),
      page.getByLabel(value, { exact: true }),
      page.getByText(value, { exact: true })
    ];
  for (const candidate of candidates) {
    const match = await findVisibleLocatorOrUndefined(candidate);
    if (match) {
      return match;
    }
  }
  return findVisibleLocator(page.locator(value), value);
}

async function findVisibleLocator(locator: Locator, description: string): Promise<Locator> {
  const visible = await findVisibleLocatorOrUndefined(locator);
  if (!visible) {
    throw new Error(`No visible browser element matches ${JSON.stringify(description)}.`);
  }
  return visible;
}

async function findVisibleLocatorOrUndefined(locator: Locator): Promise<Locator | undefined> {
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (await candidate.isVisible()) {
      return candidate;
    }
  }
  return undefined;
}

function looksLikeCssSelector(value: string): boolean {
  return value.startsWith("#")
    || value.startsWith(".")
    || value.startsWith("[")
    || value.startsWith("*")
    || /^(?:input|textarea|button|a|select|option|form|label|div|span)(?:$|[\s.#:[>])/i.test(value);
}

async function activateNewestPage(previousPage: Page): Promise<void> {
  await previousPage.waitForTimeout(250);
  const pages = browserContext?.pages();
  const newestPage = pages?.[pages.length - 1];
  if (newestPage && !newestPage.isClosed()) {
    activePage = newestPage;
  } else if (!previousPage.isClosed()) {
    activePage = previousPage;
  }
}
