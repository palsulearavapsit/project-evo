import { randomInt } from "node:crypto";
import { DEFAULT_PROVIDER_TIMEOUT_MS } from "../config/index.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ProviderTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ProviderConfig {
  provider: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
  apiKey?: string;
}

export function getProviderConfig(
  configuredTimeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
  savedConfig: { provider?: string; model?: string; baseUrl?: string } = {}
): ProviderConfig {
  const provider = process.env.EVO_PROVIDER ?? savedConfig.provider ?? "ollama";
  const isOllama = provider.toLowerCase() === "ollama";
  const savedProviderMatches = !savedConfig.provider || savedConfig.provider.toLowerCase() === provider.toLowerCase();
  const timeoutMs = resolveTimeout(process.env.EVO_TIMEOUT_MS, configuredTimeoutMs);
  const model = process.env.EVO_MODEL
    ?? (savedProviderMatches ? savedConfig.model : undefined)
    ?? (isOllama ? undefined : "gpt-4o-mini");
  if (!model) {
    throw new Error("No Ollama model is configured. Run `evo init --auto` or set EVO_MODEL.");
  }
  return {
    provider,
    model,
    baseUrl: (process.env.EVO_BASE_URL ?? (savedProviderMatches ? savedConfig.baseUrl : undefined) ?? (isOllama ? "http://localhost:11434/v1" : "https://api.openai.com/v1")).replace(/\/+$/, ""),
    timeoutMs,
    apiKey: process.env.EVO_API_KEY ?? process.env.OPENAI_API_KEY
  };
}

export async function completeChat(
  config: ProviderConfig,
  messages: ChatMessage[],
  tools: ProviderTool[]
): Promise<ChatMessage> {
  let response: Response;
  try {
    const requestInit: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        tools,
        tool_choice: "auto",
        max_tokens: 2048
      })
    };
    if (config.timeoutMs > 0) {
      requestInit.signal = AbortSignal.timeout(config.timeoutMs);
    }
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      ...requestInit
    });
  } catch (error) {
    if (config.provider.toLowerCase() === "ollama" && isConnectionFailure(error)) {
      throw new Error(
        "Could not connect to Ollama. Start it with `ollama serve`, or configure an OpenAI-compatible cloud provider with EVO_PROVIDER, EVO_MODEL, and EVO_API_KEY.",
        { cause: error }
      );
    }
    throw error;
  }
  const body: unknown = await response.json();
  if (!response.ok) {
    const detail = typeof body === "object" && body !== null && "error" in body
      ? JSON.stringify(body.error)
      : response.statusText;
    throw new Error(`Provider request failed (${response.status}): ${detail}`);
  }
  if (!isRecord(body) || !Array.isArray(body.choices) || !isRecord(body.choices[0]) || !isRecord(body.choices[0].message)) {
    throw new Error("Provider returned an invalid chat completion response.");
  }
  const message = body.choices[0].message;
  if (typeof message.content !== "string" && message.content !== null && message.content !== undefined) {
    throw new Error("Provider returned an invalid message content field.");
  }
  const content = typeof message.content === "string" ? message.content : null;
  const nativeToolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls as ToolCall[]
    : [];
  const extracted = config.provider.toLowerCase() === "ollama" && nativeToolCalls.length === 0 && content !== null
    ? extractTextToolCalls(content, tools)
    : undefined;
  return {
    role: "assistant",
    content: extracted?.content ?? content,
    ...(nativeToolCalls.length > 0
      ? { tool_calls: nativeToolCalls }
      : extracted && extracted.toolCalls.length > 0
        ? { tool_calls: extracted.toolCalls }
        : {})
  };
}

function extractTextToolCalls(
  content: string,
  tools: ProviderTool[]
): { content: string; toolCalls: ToolCall[] } {
  const activeNames = new Set(tools.map((tool) => tool.function.name));
  const replacements: Array<{ start: number; end: number }> = [];
  const toolCalls: ToolCall[] = [];
  let index = 0;
  while (index < content.length) {
    const start = content.indexOf("{", index);
    if (start < 0) {
      break;
    }
    const end = findJsonObjectEnd(content, start);
    if (end < 0) {
      index = start + 1;
      continue;
    }
    const candidate = parseToolCallCandidate(content.slice(start, end), activeNames);
    if (candidate.isToolCallShape) {
      replacements.push({ start, end });
      if (candidate.call) {
        toolCalls.push(makeToolCall(candidate.call, toolCalls.length));
      }
    }
    index = end;
  }

  let cleaned = content;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    cleaned = `${cleaned.slice(0, replacement.start)}${cleaned.slice(replacement.end)}`;
  }
  if (replacements.length > 0) {
    cleaned = cleaned
      .replace(/<\/?tool_call\b[^>]*>/gi, "")
      .replace(/```(?:json)?\s*```/gi, "");
  }
  return { content: cleaned.trim(), toolCalls };
}

function parseToolCallCandidate(
  candidate: string,
  activeNames: Set<string>
): { isToolCallShape: boolean; call?: { name: string; arguments: Record<string, unknown> } } {
  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch {
    try {
      value = JSON.parse(repairShellArithmetic(candidate));
    } catch {
      value = undefined;
    }
  }

  const parsedName = isRecord(value) && typeof value.name === "string" ? value.name : undefined;
  const rawName = /"name"\s*:\s*("(?:\\.|[^"\\])*")/.exec(candidate)?.[1];
  let candidateName = parsedName;
  if (!candidateName && rawName) {
    try {
      candidateName = JSON.parse(rawName) as string;
    } catch {
      candidateName = undefined;
    }
  }
  const isToolCallShape = candidateName !== undefined && /"arguments"\s*:/.test(candidate);
  let argumentsValue: unknown = isRecord(value) ? value.arguments : undefined;
  if (typeof argumentsValue === "string") {
    try {
      argumentsValue = JSON.parse(argumentsValue);
    } catch {
      argumentsValue = undefined;
    }
  }
  if (
    isToolCallShape
    && isRecord(value)
    && typeof value.name === "string"
    && activeNames.has(value.name)
    && isRecord(argumentsValue)
  ) {
    return { isToolCallShape: true, call: { name: value.name, arguments: argumentsValue } };
  }
  return { isToolCallShape };
}

function repairShellArithmetic(candidate: string): string {
  let text = candidate;
  let index = 0;
  while (index < text.length) {
    if (text[index] === "\"") {
      const stringEnd = findJsonStringEnd(text, index);
      if (stringEnd < 0) {
        break;
      }
      const plusIndex = skipWhitespace(text, stringEnd + 1);
      if (text[plusIndex] === "+") {
        const expressionStart = skipWhitespace(text, plusIndex + 1);
        const expressionEnd = findShellArithmeticEnd(text, expressionStart);
        if (expressionEnd >= 0) {
          const value = evaluateShellArithmetic(text.slice(expressionStart + 3, expressionEnd - 2));
          if (value !== undefined) {
            const prefix = JSON.parse(text.slice(index, stringEnd + 1)) as string;
            const replacement = JSON.stringify(`${prefix}${value}`);
            text = `${text.slice(0, index)}${replacement}${text.slice(expressionEnd)}`;
            index += replacement.length;
            continue;
          }
        }
      }
      index = stringEnd + 1;
      continue;
    }
    if (text.startsWith("$((", index)) {
      const expressionEnd = findShellArithmeticEnd(text, index);
      if (expressionEnd >= 0) {
        const value = evaluateShellArithmetic(text.slice(index + 3, expressionEnd - 2));
        if (value !== undefined) {
          const replacement = String(value);
          text = `${text.slice(0, index)}${replacement}${text.slice(expressionEnd)}`;
          index += replacement.length;
          continue;
        }
      }
    }
    index += 1;
  }
  return text;
}

function findJsonStringEnd(text: string, start: number): number {
  let escaped = false;
  for (let index = start + 1; index < text.length; index += 1) {
    if (escaped) {
      escaped = false;
    } else if (text[index] === "\\") {
      escaped = true;
    } else if (text[index] === "\"") {
      return index;
    }
  }
  return -1;
}

function findShellArithmeticEnd(text: string, start: number): number {
  if (!text.startsWith("$((", start)) {
    return -1;
  }
  let depth = 0;
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "(") {
      depth += 1;
    } else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

function evaluateShellArithmetic(expression: string): number | undefined {
  const tokens: string[] = [];
  let remaining = expression;
  while (remaining.trim()) {
    const match = /^\s*(RANDOM|\d+|[()+\-*/%])/i.exec(remaining);
    if (!match) {
      return undefined;
    }
    tokens.push(match[1].toUpperCase());
    remaining = remaining.slice(match[0].length);
  }
  let position = 0;

  function parsePrimary(): number | undefined {
    const token = tokens[position++];
    if (token === "+" || token === "-") {
      const value = parsePrimary();
      return value === undefined ? undefined : token === "-" ? -value : value;
    }
    if (token === "(") {
      const value = parseSum();
      if (tokens[position] !== ")") {
        return undefined;
      }
      position += 1;
      return value;
    }
    if (token === "RANDOM") {
      return randomInt(0, 32_768);
    }
    return token && /^\d+$/.test(token) ? Number(token) : undefined;
  }

  function parseProduct(): number | undefined {
    let value = parsePrimary();
    while (value !== undefined && ["*", "/", "%"].includes(tokens[position])) {
      const operator = tokens[position++];
      const right = parsePrimary();
      if (right === undefined || ((operator === "/" || operator === "%") && right === 0)) {
        return undefined;
      }
      value = operator === "*"
        ? value * right
        : operator === "/" ? Math.trunc(value / right) : value % right;
    }
    return value;
  }

  function parseSum(): number | undefined {
    let value = parseProduct();
    while (value !== undefined && ["+", "-"].includes(tokens[position])) {
      const operator = tokens[position++];
      const right = parseProduct();
      if (right === undefined) {
        return undefined;
      }
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }

  const value = parseSum();
  return position === tokens.length && value !== undefined && Number.isSafeInteger(value)
    ? value
    : undefined;
}

function skipWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/.test(text[index])) {
    index += 1;
  }
  return index;
}

function findJsonObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
      continue;
    }
    if (character === "\"") {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

function makeToolCall(
  call: { name: string; arguments: Record<string, unknown> },
  index: number
): ToolCall {
  return {
    id: `ollama-text-tool-${index + 1}`,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.arguments) }
  };
}

function resolveTimeout(environmentValue: string | undefined, configuredTimeoutMs: number): number {
  if (environmentValue === undefined) {
    return configuredTimeoutMs;
  }
  const parsed = Number(environmentValue);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("EVO_TIMEOUT_MS must be a non-negative safe integer in milliseconds.");
  }
  return parsed;
}

function isConnectionFailure(error: unknown): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    if (/fetch failed/i.test(current.message) || ("code" in current && current.code === "ECONNREFUSED")) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
