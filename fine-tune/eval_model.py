#!/usr/bin/env python3
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional


SCRIPT_DIR = Path(__file__).resolve().parent
OUTPUT_FILE = SCRIPT_DIR / "outputs" / "eval_report.json"
CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
TAGS_URL = "http://127.0.0.1:11434/api/tags"
DESKTOP = r"C:\Users\ARAVPALSULE\Desktop"
EVO_PROJECT = rf"{DESKTOP}\evo"


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "shell_exec",
            "description": "Run an approved read-only or developer command.",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string"},
                    "cwd": {"type": "string"},
                },
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fs_write_docx",
            "description": "Write and verify a Word document.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "title": {"type": "string"},
                    "body": {"type": "string"},
                },
                "required": ["path", "title", "body"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fs_write",
            "description": "Write and verify a text or code file.",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}, "content": {"type": "string"}},
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_open_visible",
            "description": "Open a visible browser page.",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string"}},
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_extract_page",
            "description": "Extract concise page content once.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
]


def tool_turn(name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": f"eval_{name}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(arguments)},
            }
        ],
    }


def build_test_cases() -> List[Dict[str, Any]]:
    cases = [
        {
            "id": "hw_gpu",
            "category": "Hardware diagnostics",
            "messages": [{"role": "system", "content": "Query local hardware; never guess."},
                         {"role": "user", "content": "What NVIDIA GPU and VRAM are installed?"}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"},
                 "tool_response": "NVIDIA GeForce RTX 4060, 8192 MiB"},
            ],
        },
        {
            "id": "hw_fallback",
            "category": "Hardware diagnostics",
            "messages": [{"role": "system", "content": "Query local hardware; use nvidia-smi fallback if needed."},
                         {"role": "user", "content": "Identify the graphics card and VRAM."}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"},
                 "tool_response": ""},
                {"tool": "shell_exec",
                 "arguments": {"command": "nvidia-smi"},
                 "tool_response": "NVIDIA-SMI reports GeForce RTX 4060, 8192 MiB"},
            ],
        },
        {
            "id": "hw_cpu_ram",
            "category": "Hardware diagnostics",
            "messages": [{"role": "system", "content": "Use Get-CimInstance for CPU and RAM."},
                         {"role": "user", "content": "Check my CPU model and installed RAM."}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors"},
                 "tool_response": "Name=Intel(R) Core(TM) i5-13600K, Cores=14, LogicalProcessors=20"},
                {"tool": "shell_exec",
                 "arguments": {"command": "Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory"},
                 "tool_response": "TotalPhysicalMemory=34359738368"},
            ],
        },
        {
            "id": "docx_desktop",
            "category": "Path & document fidelity",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Use exact paths."},
                         {"role": "user", "content": "Create Project Notes on my Desktop as Project_Notes.docx."}],
            "expected": [{"tool": "fs_write_docx",
                          "arguments": {"path": rf"{DESKTOP}\Project_Notes.docx",
                                       "title": "Project Notes",
                                       "body": "Project Evo is a local-first coding assistant."},
                          "tool_response": "verified: true"}],
        },
        {
            "id": "text_desktop",
            "category": "Path & document fidelity",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Use exact paths."},
                         {"role": "user", "content": "Write README_notes.md on my Desktop with this exact text: Keep this file concise."}],
            "expected": [{"tool": "fs_write",
                          "arguments": {"path": rf"{DESKTOP}\README_notes.md",
                                       "content": "Keep this file concise."},
                          "tool_response": "verified: true"}],
        },
        {
            "id": "script_project",
            "category": "Path & document fidelity",
            "messages": [{"role": "system", "content": f"Resolved project path: {EVO_PROJECT}. Use exact paths."},
                         {"role": "user", "content": "Create check_torch.py in my evo project and write a CUDA availability print."}],
            "expected": [{"tool": "fs_write",
                          "arguments": {"path": rf"{EVO_PROJECT}\check_torch.py",
                                       "content": "import torch\nprint(torch.cuda.is_available())"},
                          "tool_response": "verified: true"}],
        },
        {
            "id": "docx_filename",
            "category": "Path & document fidelity",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Never use placeholders."},
                         {"role": "user", "content": "Save Experiment_Log.docx on my Desktop."}],
            "expected": [{"tool": "fs_write_docx",
                          "arguments": {"path": rf"{DESKTOP}\Experiment_Log.docx",
                                       "title": "Experiment Log",
                                       "body": "Document each experiment with its measured result."},
                          "tool_response": "verified: true"}],
        },
        {
            "id": "browser_example",
            "category": "Multi-step browser chaining",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Single-pass browser workflow."},
                         {"role": "user", "content": "Open https://example.com, extract it once, and save the summary as Example_Domain.docx on Desktop."}],
            "expected": [
                {"tool": "browser_open_visible",
                 "arguments": {"url": "https://example.com"},
                 "tool_response": "Page opened."},
                {"tool": "browser_extract_page",
                 "arguments": {},
                 "tool_response": "Example Domain; illustrative domain for documentation examples."},
                {"tool": "fs_write_docx",
                 "arguments": {"path": rf"{DESKTOP}\Example_Domain.docx",
                               "title": "Example Domain",
                               "body": "Example Domain; illustrative domain for documentation examples."},
                 "tool_response": "verified: true"},
            ],
        },
        {
            "id": "browser_iana",
            "category": "Multi-step browser chaining",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Extract once, then save."},
                         {"role": "user", "content": "Open the IANA example-domain page and save a DOCX named Web_Research.docx on Desktop."}],
            "expected": [
                {"tool": "browser_open_visible",
                 "arguments": {"url": "https://www.iana.org/help/example-domains"},
                 "tool_response": "Page opened."},
                {"tool": "browser_extract_page",
                 "arguments": {},
                 "tool_response": "IANA explains reserved example domains."},
                {"tool": "fs_write_docx",
                 "arguments": {"path": rf"{DESKTOP}\Web_Research.docx",
                               "title": "Example Domains",
                               "body": "IANA explains reserved example domains."},
                 "tool_response": "verified: true"},
            ],
        },
        {
            "id": "browser_python",
            "category": "Multi-step browser chaining",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. No repeated extraction."},
                         {"role": "user", "content": "Open the Python pathlib docs, extract once, and save pathlib_summary.docx to Desktop."}],
            "expected": [
                {"tool": "browser_open_visible",
                 "arguments": {"url": "https://docs.python.org/3/library/pathlib.html"},
                 "tool_response": "Page opened."},
                {"tool": "browser_extract_page",
                 "arguments": {},
                 "tool_response": "pathlib provides object-oriented filesystem paths."},
                {"tool": "fs_write_docx",
                 "arguments": {"path": rf"{DESKTOP}\pathlib_summary.docx",
                               "title": "Python pathlib",
                               "body": "pathlib provides object-oriented filesystem paths."},
                 "tool_response": "verified: true"},
            ],
        },
        {
            "id": "restraint_python",
            "category": "Tool restraint",
            "messages": [{"role": "system", "content": "Answer directly; do not use tools."},
                         {"role": "user", "content": "In Python, return the longest word in a string."}],
            "expected": [],
        },
        {
            "id": "restraint_javascript",
            "category": "Tool restraint",
            "messages": [{"role": "system", "content": "Answer directly; do not use tools."},
                         {"role": "user", "content": "Write a reusable JavaScript debounce function."}],
            "expected": [],
        },
        {
            "id": "restraint_async",
            "category": "Tool restraint",
            "messages": [{"role": "system", "content": "Answer directly; do not use tools."},
                         {"role": "user", "content": "Why can async I/O improve a web scraper?"}],
            "expected": [],
        },
        {
            "id": "recovery_placeholder",
            "category": "Error recovery",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Recover from missing paths."},
                         {"role": "user", "content": r"Run python test_07.py in C:\Users\<username>\Desktop\missing-project-07."}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "python test_07.py",
                               "cwd": rf"{DESKTOP}\missing-project-07"},
                 "tool_response": "Error: working directory does not exist.",
                 "simulated_error": True},
                {"tool": "shell_exec",
                 "arguments": {"command": "Get-ChildItem -Name " + DESKTOP},
                 "tool_response": "evo-project"},
                {"tool": "shell_exec",
                 "arguments": {"command": "python test_07.py",
                               "cwd": rf"{DESKTOP}\evo-project"},
                 "tool_response": "Script completed successfully."},
            ],
        },
        {
            "id": "recovery_missing_folder",
            "category": "Error recovery",
            "messages": [{"role": "system", "content": f"Resolved Desktop path: {DESKTOP}. Inspect the error, then retry."},
                         {"role": "user", "content": rf"Run npm test in {DESKTOP}\missing-project."}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "npm test",
                               "cwd": rf"{DESKTOP}\missing-project"},
                 "tool_response": "cwd does not exist.",
                 "simulated_error": True},
                {"tool": "shell_exec",
                 "arguments": {"command": "Get-ChildItem -Name " + DESKTOP},
                 "tool_response": "evo"},
                {"tool": "shell_exec",
                 "arguments": {"command": "npm test",
                               "cwd": EVO_PROJECT},
                 "tool_response": "Pass"},
            ],
        },
        {
            "id": "recovery_bad_flag",
            "category": "Error recovery",
            "messages": [{"role": "system", "content": f"Resolved project path: {EVO_PROJECT}. Recover from command errors."},
                         {"role": "user", "content": "Run only the shell classifier unit test."}],
            "expected": [
                {"tool": "shell_exec",
                 "arguments": {"command": "npm test -- --test-name-pattern=shell classifier",
                               "cwd": EVO_PROJECT},
                 "tool_response": "Unknown option: --test-name-pattern",
                 "simulated_error": True},
                {"tool": "shell_exec",
                 "arguments": {"command": 'node --test --test-name-pattern="shell classifier" tests/unit/core.test.mjs',
                               "cwd": EVO_PROJECT},
                 "tool_response": "Pass"},
            ],
        },
    ]
    return cases


def http_json(url: str, payload: Optional[Dict[str, Any]], timeout: float) -> Any:
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method="POST" if payload is not None else "GET")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def call_chat(model: str, messages: List[Dict[str, Any]], timeout: float) -> tuple[Optional[Dict[str, Any]], Optional[str], float]:
    payload = {
        "model": model,
        "messages": messages,
        "tools": TOOLS,
        "tool_choice": "auto",
        "temperature": 0.15,
        "max_tokens": 1024,
    }
    started = time.perf_counter()
    try:
        result = http_json(CHAT_URL, payload, timeout)
        elapsed = time.perf_counter() - started
        return result, None, elapsed
    except urllib.error.HTTPError as exc:
        elapsed = time.perf_counter() - started
        detail = exc.read().decode("utf-8", errors="replace")
        return None, f"HTTP {exc.code}: {detail}", elapsed
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        elapsed = time.perf_counter() - started
        return None, f"{type(exc).__name__}: {exc}", elapsed
    except json.JSONDecodeError as exc:
        elapsed = time.perf_counter() - started
        return None, f"Invalid JSON response: {exc}", elapsed


def response_parts(response: Optional[Dict[str, Any]]) -> tuple[Optional[Dict[str, Any]], bool]:
    if not isinstance(response, dict):
        return None, False
    choices = response.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return None, False
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return None, False
    return message, True


def validate_schema(message: Optional[Dict[str, Any]], envelope_valid: bool) -> bool:
    if not envelope_valid or not isinstance(message, dict):
        return False
    if "role" not in message:
        return False
    content = message.get("content")
    tool_calls = message.get("tool_calls")
    if content is not None and not isinstance(content, str):
        return False
    if tool_calls is None:
        return isinstance(content, str)
    if not isinstance(tool_calls, list):
        return False
    for call in tool_calls:
        if not isinstance(call, dict):
            return False
        if call.get("type") != "function" or not isinstance(call.get("id"), str):
            return False
        function = call.get("function")
        if not isinstance(function, dict) or not isinstance(function.get("name"), str):
            return False
        arguments = function.get("arguments")
        if not isinstance(arguments, str):
            return False
        try:
            parsed = json.loads(arguments)
        except json.JSONDecodeError:
            return False
        if not isinstance(parsed, dict):
            return False
    return True


def parsed_tool_calls(message: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not isinstance(message, dict):
        return []
    raw_calls = message.get("tool_calls")
    if isinstance(raw_calls, list):
        calls = []
        for call in raw_calls:
            if not isinstance(call, dict) or not isinstance(call.get("function"), dict):
                continue
            function = call["function"]
            try:
                arguments = json.loads(function.get("arguments", "{}"))
            except json.JSONDecodeError:
                arguments = function.get("arguments")
            calls.append({"name": function.get("name"), "arguments": arguments})
        if calls:
            return calls

    content = message.get("content")
    if not isinstance(content, str):
        return []
    active_names = {
        tool["function"]["name"]
        for tool in TOOLS
    }
    decoder = json.JSONDecoder()
    calls = []
    index = 0
    while index < len(content):
        start = content.find("{", index)
        if start < 0:
            break
        try:
            candidate, end = decoder.raw_decode(content[start:])
        except json.JSONDecodeError:
            index = start + 1
            continue
        index = start + end
        if not isinstance(candidate, dict):
            continue
        name = candidate.get("name")
        if not isinstance(name, str) or name not in active_names:
            continue
        arguments = candidate.get("arguments")
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError:
                continue
        if isinstance(arguments, dict):
            calls.append({"name": name, "arguments": arguments})
    return calls


def arguments_match(actual: Any, expected: Any) -> bool:
    if not isinstance(actual, dict) or not isinstance(expected, dict):
        return False
    if set(actual.keys()) != set(expected.keys()):
        return False
    for key, value in expected.items():
        if actual.get(key) != value:
            return False
    return True


def available_models() -> Optional[List[str]]:
    try:
        request = urllib.request.Request(TAGS_URL, headers={"Accept": "application/json"}, method="GET")
        with urllib.request.urlopen(request, timeout=5) as response:
            data = json.loads(response.read().decode("utf-8"))
        return [item["name"] for item in data.get("models", []) if isinstance(item, dict) and item.get("name")]
    except Exception:
        return None


def resolve_fine_model(requested: str, available: Optional[List[str]]) -> str:
    if requested:
        return requested
    candidates = ["palsulearav934/evo-coder:7b", "evo-coder:7b"]
    if available:
        for candidate in candidates:
            if candidate in available:
                return candidate
    return candidates[0]


def run_case(model: str, case: Dict[str, Any], timeout: float) -> Dict[str, Any]:
    messages = [dict(message) for message in case["messages"]]
    expected = case["expected"]
    latencies = []
    requests = []
    selection_passes = []
    argument_passes = []
    schema_passes = []
    errors = []
    calls_seen = []

    if not expected:
        response, error, elapsed = call_chat(model, messages, timeout)
        latencies.append(elapsed)
        message, envelope_valid = response_parts(response)
        schema_passes.append(validate_schema(message, envelope_valid))
        calls = parsed_tool_calls(message)
        calls_seen.extend(calls)
        selection_passes.append(1.0 if not calls else 0.0)
        argument_passes.append(1.0 if not calls and isinstance(message, dict) and isinstance(message.get("content"), str) and message["content"].strip() else 0.0)
        requests.append({"response": response, "error": error})
        if error:
            errors.append(error)
    else:
        for step_index, expected_step in enumerate(expected):
            response, error, elapsed = call_chat(model, messages, timeout)
            latencies.append(elapsed)
            message, envelope_valid = response_parts(response)
            schema_passes.append(validate_schema(message, envelope_valid))
            calls = parsed_tool_calls(message)
            calls_seen.extend(calls)
            requests.append({"response": response, "error": error})
            if error:
                errors.append(error)

            if calls:
                actual = calls[0]
                selection_passes.append(1.0 if len(calls) == 1 and actual["name"] == expected_step["tool"] else 0.0)
                argument_passes.append(1.0 if len(calls) == 1 and actual["name"] == expected_step["tool"]
                                       and arguments_match(actual["arguments"], expected_step["arguments"]) else 0.0)
            else:
                selection_passes.append(0.0)
                argument_passes.append(0.0)

            if calls and len(calls) == 1 and calls[0]["name"] == expected_step["tool"]:
                actual_call = calls[0]
                messages.append(tool_turn(actual_call["name"], actual_call["arguments"]))
                messages.append({
                    "role": "tool",
                    "tool_call_id": f"eval_{actual_call['name']}",
                    "content": expected_step["tool_response"],
                })
            else:
                remaining = len(expected) - step_index - 1
                selection_passes.extend([0.0] * remaining)
                argument_passes.extend([0.0] * remaining)
                break

    return {
        "id": case["id"],
        "category": case["category"],
        "schema_valid": 100.0 * (sum(schema_passes) / len(schema_passes) if schema_passes else 0.0),
        "tool_selection": 100.0 * (sum(selection_passes) / len(selection_passes) if selection_passes else 0.0),
        "argument_accuracy": 100.0 * (sum(argument_passes) / len(argument_passes) if argument_passes else 0.0),
        "latency_s": sum(latencies) / len(latencies) if latencies else 0.0,
        "calls_seen": calls_seen,
        "errors": errors,
        "requests": requests,
    }


def summarize(results: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not results:
        return {
            "schema_format_validity_pct": 0.0,
            "tool_selection_accuracy_pct": 0.0,
            "argument_path_accuracy_pct": 0.0,
            "average_latency_s": 0.0,
        }
    count = len(results)
    return {
        "schema_format_validity_pct": round(sum(r["schema_valid"] for r in results) / count, 2),
        "tool_selection_accuracy_pct": round(sum(r["tool_selection"] for r in results) / count, 2),
        "argument_path_accuracy_pct": round(sum(r["argument_accuracy"] for r in results) / count, 2),
        "average_latency_s": round(sum(r["latency_s"] for r in results) / count, 3),
    }


def print_table(fine_name: str, base_name: str, fine_summary: Dict[str, Any], base_summary: Dict[str, Any]) -> None:
    headers = ["Metric", fine_name, base_name]
    rows = [
        ("Schema & Format Validity (%)", fine_summary["schema_format_validity_pct"], base_summary["schema_format_validity_pct"]),
        ("Tool Selection Accuracy (%)", fine_summary["tool_selection_accuracy_pct"], base_summary["tool_selection_accuracy_pct"]),
        ("Argument & Path Accuracy (%)", fine_summary["argument_path_accuracy_pct"], base_summary["argument_path_accuracy_pct"]),
        ("Average Latency (s)", fine_summary["average_latency_s"], base_summary["average_latency_s"]),
    ]
    widths = [
        max(len(headers[0]), *(len(str(row[0])) for row in rows)),
        max(len(headers[1]), *(len(str(row[1])) for row in rows)),
        max(len(headers[2]), *(len(str(row[2])) for row in rows)),
    ]
    print()
    print(" | ".join(str(value).ljust(width) for value, width in zip(headers, widths)))
    print("-+-".join("-" * width for width in widths))
    for label, fine_value, base_value in rows:
        print(" | ".join(
            [
                label.ljust(widths[0]),
                str(fine_value).ljust(widths[1]),
                str(base_value).ljust(widths[2]),
            ]
        ))


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark Evo Coder against the Qwen Coder base model via Ollama.")
    parser.add_argument("--fine-model", default="", help="Fine-tuned Ollama model name.")
    parser.add_argument("--base-model", default="qwen2.5-coder:7b", help="Base Ollama model name.")
    parser.add_argument("--timeout", type=float, default=60.0, help="HTTP timeout in seconds.")
    parser.add_argument("--output", default=str(OUTPUT_FILE), help="JSON report path.")
    args = parser.parse_args()

    cases = build_test_cases()
    if len(cases) != 16:
        print(f"ERROR: expected 16 test cases, found {len(cases)}", file=sys.stderr)
        return 1

    available = available_models()
    fine_model = resolve_fine_model(args.fine_model, available)
    base_model = args.base_model

    print(f"Endpoint: {CHAT_URL}")
    print(f"Fine-tuned model: {fine_model}")
    print(f"Base model: {base_model}")
    print(f"Running {len(cases)} held-out test cases...")

    if available is not None and fine_model not in available:
        print(
            f"WARNING: fine-tuned model '{fine_model}' is not installed in Ollama. "
            "Fine-tuned results will contain endpoint errors.",
            file=sys.stderr,
        )

    fine_results = [run_case(fine_model, case, args.timeout) for case in cases]
    base_results = [run_case(base_model, case, args.timeout) for case in cases]

    fine_summary = summarize(fine_results)
    base_summary = summarize(base_results)
    print_table(fine_model, base_model, fine_summary, base_summary)

    report = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "endpoint": CHAT_URL,
        "test_count": len(cases),
        "desktop_path": DESKTOP,
        "models": {
            fine_model: {
                "summary": fine_summary,
                "results": fine_results,
            },
            base_model: {
                "summary": base_summary,
                "results": base_results,
            },
        },
    }
    output_path = Path(args.output).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nFull results saved to: {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
