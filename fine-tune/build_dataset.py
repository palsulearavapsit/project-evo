#!/usr/bin/env python3
import argparse
import json
import random
from pathlib import Path


TOOLS = {
    "shell_exec": {"type": "function", "function": {"name": "shell_exec", "description": "Run an approved read-only or developer command.", "parameters": {"type": "object", "properties": {"command": {"type": "string"}, "cwd": {"type": "string"}}, "required": ["command"]}}},
    "fs_write_docx": {"type": "function", "function": {"name": "fs_write_docx", "description": "Write and verify a Word document.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "title": {"type": "string"}, "body": {"type": "string"}}, "required": ["path", "title", "body"]}}},
    "fs_write_pdf": {"type": "function", "function": {"name": "fs_write_pdf", "description": "Write and verify a PDF document.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "title": {"type": "string"}, "body": {"type": "string"}}, "required": ["path", "title", "body"]}}},
    "fs_write_csv": {"type": "function", "function": {"name": "fs_write_csv", "description": "Write and verify a CSV file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "headers": {"type": "array"}, "rows": {"type": "array"}}, "required": ["path", "headers", "rows"]}}},
    "fs_write": {"type": "function", "function": {"name": "fs_write", "description": "Write and verify a text or code file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}}},
    "browser_open_visible": {"type": "function", "function": {"name": "browser_open_visible", "description": "Open a visible browser page.", "parameters": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]}}},
    "browser_extract_page": {"type": "function", "function": {"name": "browser_extract_page", "description": "Extract concise page content once.", "parameters": {"type": "object", "properties": {}, "required": []}}},
}


def tool_call(name, arguments):
    return {"role": "assistant", "content": None, "tool_calls": [{"id": f"call_{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}]}


def trajectory(title, messages, tools):
    return {"messages": [{"role": "system", "content": title}] + messages, "tools": tools}


EVO = [
    trajectory("GPU diagnostics", [
        {"role": "user", "content": "What NVIDIA GPU and VRAM do I have?"},
        tool_call("shell_exec", {"command": "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "NVIDIA GeForce RTX 3050 Laptop GPU, 4096 MiB"},
        {"role": "assistant", "content": "The local NVIDIA query reports an NVIDIA GeForce RTX 3050 Laptop GPU with 4096 MiB of VRAM."},
    ], [TOOLS["shell_exec"]]),
    trajectory("GPU fallback", [
        {"role": "user", "content": "Identify my graphics card and memory."},
        tool_call("shell_exec", {"command": "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": ""},
        tool_call("shell_exec", {"command": "nvidia-smi"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "NVIDIA-SMI reports GeForce RTX 3050 and 4096 MiB"},
        {"role": "assistant", "content": "The fallback `nvidia-smi` output identifies a GeForce RTX 3050 with 4096 MiB of VRAM."},
    ], [TOOLS["shell_exec"]]),
    trajectory("CPU RAM diagnostics", [
        {"role": "user", "content": "Which CPU and how much RAM are installed?"},
        tool_call("shell_exec", {"command": "Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "Name=AMD Ryzen 7 5800H, Cores=8, LogicalProcessors=16"},
        tool_call("shell_exec", {"command": "Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "TotalPhysicalMemory=17179869184"},
        {"role": "assistant", "content": "The system reports an AMD Ryzen 7 5800H (8 cores, 16 logical processors) and 16 GiB of total physical memory."},
    ], [TOOLS["shell_exec"]]),
    trajectory("Hardware fallback", [
        {"role": "user", "content": "Check my GPU with Windows tools."},
        tool_call("shell_exec", {"command": "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "Name=NVIDIA GeForce RTX 3050 Laptop GPU, AdapterRAM=4294967296"},
        {"role": "assistant", "content": "Win32_VideoController reports NVIDIA GeForce RTX 3050 Laptop GPU with 4 GiB of AdapterRAM."},
    ], [TOOLS["shell_exec"]]),
]

DOC_PATH = "C:\\Users\\ARAVPALSULE\\Desktop"

EVO += [
    trajectory("DOCX creation", [
        {"role": "user", "content": "Create a project summary Word document on my Desktop."},
        tool_call("fs_write_docx", {"path": DOC_PATH + "\\Project_Summary.docx", "title": "Project Summary", "body": "Project Evo is a local-first terminal coding assistant."}),
        {"role": "tool", "tool_call_id": "call_fs_write_docx", "content": "verified: true"},
        {"role": "assistant", "content": "Saved and verified C:\\Users\\ARAVPALSULE\\Desktop\\Project_Summary.docx."},
    ], [TOOLS["fs_write_docx"]]),
    trajectory("PDF creation", [
        {"role": "user", "content": "Save a PDF report named GPU_Report.pdf in Documents."},
        tool_call("fs_write_pdf", {"path": "C:\\Users\\ARAVPALSULE\\Documents\\GPU_Report.pdf", "title": "GPU Report", "body": "VRAM and GPU details queried locally."}),
        {"role": "tool", "tool_call_id": "call_fs_write_pdf", "content": "verified: true"},
        {"role": "assistant", "content": "Saved and verified C:\\Users\\ARAVPALSULE\\Documents\\GPU_Report.pdf."},
    ], [TOOLS["fs_write_pdf"]]),
    trajectory("CSV creation", [
        {"role": "user", "content": "Make a hardware inventory CSV on the Desktop."},
        tool_call("fs_write_csv", {"path": DOC_PATH + "\\hardware_inventory.csv", "headers": ["Component", "Specification"], "rows": [["GPU", "RTX 3050"], ["RAM", "16 GiB"]]}),
        {"role": "tool", "tool_call_id": "call_fs_write_csv", "content": "verified: true"},
        {"role": "assistant", "content": "Saved and verified C:\\Users\\ARAVPALSULE\\Desktop\\hardware_inventory.csv."},
    ], [TOOLS["fs_write_csv"]]),
]

EVO += [
    trajectory("Browser document workflow", [
        {"role": "user", "content": "Open example.com, extract the page summary, and save it as a DOCX on Desktop."},
        tool_call("browser_open_visible", {"url": "https://example.com"}),
        {"role": "tool", "tool_call_id": "call_browser_open_visible", "content": "Page opened"},
        tool_call("browser_extract_page", {}),
        {"role": "tool", "tool_call_id": "call_browser_extract_page", "content": "Example Domain; illustrative domain for documentation examples"},
        tool_call("fs_write_docx", {"path": DOC_PATH + "\\Example_Domain.docx", "title": "Example Domain", "body": "Example Domain; illustrative domain for documentation examples"}),
        {"role": "tool", "tool_call_id": "call_fs_write_docx", "content": "verified: true"},
        {"role": "assistant", "content": "Extracted the page once and saved C:\\Users\\ARAVPALSULE\\Desktop\\Example_Domain.docx."},
    ], [TOOLS["browser_open_visible"], TOOLS["browser_extract_page"], TOOLS["fs_write_docx"]]),
]

EVO += [
    trajectory("PyTorch script", [
        {"role": "user", "content": "Create and run a basic PyTorch GPU check script in the current project."},
        tool_call("fs_write", {"path": "C:\\Users\\ARAVPALSULE\\Desktop\\evo\\check_torch.py", "content": "import torch\nprint(torch.__version__)\nprint(torch.cuda.is_available())\nprint(torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')"}),
        {"role": "tool", "tool_call_id": "call_fs_write", "content": "verified: true"},
        tool_call("shell_exec", {"command": "python check_torch.py", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "2.5.1\nTrue\nNVIDIA GeForce RTX 3050"},
        {"role": "assistant", "content": "Created and ran check_torch.py; PyTorch found the NVIDIA GPU."},
    ], [TOOLS["fs_write"], TOOLS["shell_exec"]]),
    trajectory("GAN training script", [
        {"role": "user", "content": "Write a minimal CIFAR-10 GAN training script and run one smoke batch."},
        tool_call("fs_write", {"path": "C:\\Users\\ARAVPALSULE\\Desktop\\evo\\gan_smoke.py", "content": "import torch\nfrom torch import nn\nG=nn.Sequential(nn.Linear(100,256),nn.ReLU(),nn.Linear(256,3072))\nnoise=torch.randn(2,100)\nprint(G(noise).shape)"}),
        {"role": "tool", "tool_call_id": "call_fs_write", "content": "verified: true"},
        tool_call("shell_exec", {"command": "python gan_smoke.py", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "torch.Size([2, 3072])"},
        {"role": "assistant", "content": "Created gan_smoke.py and verified that a 2-sample GAN output tensor has shape [2, 3072]."},
    ], [TOOLS["fs_write"], TOOLS["shell_exec"]]),
    trajectory("RL script", [
        {"role": "user", "content": "Create a small CartPole reinforcement-learning example and execute it."},
        tool_call("fs_write", {"path": "C:\\Users\\ARAVPALSULE\\Desktop\\evo\\rl_cartpole.py", "content": "import gymnasium as gym\nenv=gym.make('CartPole-v1')\nobs,info=env.reset()\nprint(obs.shape)\nenv.close()"}),
        {"role": "tool", "tool_call_id": "call_fs_write", "content": "verified: true"},
        tool_call("shell_exec", {"command": "python rl_cartpole.py", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "(4,)"},
        {"role": "assistant", "content": "The CartPole script was created and ran successfully, confirming a 4-value observation."},
    ], [TOOLS["fs_write"], TOOLS["shell_exec"]]),
    trajectory("CUDA benchmark", [
        {"role": "user", "content": "Create a CUDA matrix benchmark and run it on the local RTX GPU."},
        tool_call("fs_write", {"path": "C:\\Users\\ARAVPALSULE\\Desktop\\evo\\cuda_benchmark.py", "content": "import torch\nsize=1024\na=torch.randn(size,size,device='cuda')\nb=torch.randn(size,size,device='cuda')\nprint(torch.matmul(a,b).shape)"}),
        {"role": "tool", "tool_call_id": "call_fs_write", "content": "verified: true"},
        tool_call("shell_exec", {"command": "python cuda_benchmark.py", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "torch.Size([1024, 1024])"},
        {"role": "assistant", "content": "Created and executed the CUDA benchmark successfully, producing a 1024 by 1024 tensor on the local GPU."},
    ], [TOOLS["fs_write"], TOOLS["shell_exec"]]),
]

EVO += [
    trajectory("Path recovery", [
        {"role": "user", "content": "Run tests in C:\\Users\\ARAVPALSULE\\Desktop\\missing-project."},
        tool_call("shell_exec", {"command": "npm test", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\missing-project"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "cwd does not exist"},
        tool_call("shell_exec", {"command": "Get-ChildItem C:\\Users\\ARAVPALSULE\\Desktop"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "evo"},
        {"role": "assistant", "content": "That path is missing. The Desktop contains `evo`; I would run `npm test` inside C:\\Users\\ARAVPALSULE\\Desktop\\evo instead."},
    ], [TOOLS["shell_exec"]]),
    trajectory("Command recovery", [
        {"role": "user", "content": "Run the unit test for the shell classifier."},
        tool_call("shell_exec", {"command": "npm test -- --test-name-pattern=shell classifier", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "Unknown option: --test-name-pattern"},
        tool_call("shell_exec", {"command": "node --test --test-name-pattern=\"shell classifier\" tests/unit/core.test.mjs", "cwd": "C:\\Users\\ARAVPALSULE\\Desktop\\evo"}),
        {"role": "tool", "tool_call_id": "call_shell_exec", "content": "Pass"},
        {"role": "assistant", "content": "The npm wrapper rejected that flag, so I corrected the command and ran the targeted Node test successfully."},
    ], [TOOLS["shell_exec"]]),
]

GENERAL = [
    {"messages": [{"role": "system", "content": "Write clear, correct general coding solutions."}, {"role": "user", "content": "In Python, return the longest word in a string."}, {"role": "assistant", "content": "```python\ndef longest_word(text: str) -> str:\n    words = text.split()\n    return max(words, key=len) if words else \"\"\n```"}]},
    {"messages": [{"role": "system", "content": "Explain code clearly."}, {"role": "user", "content": "Why can async I/O improve a web scraper?"}, {"role": "assistant", "content": "Async I/O lets tasks yield while waiting for network responses, so independent requests overlap rather than blocking one thread."}]},
    {"messages": [{"role": "system", "content": "Write correct type-safe code."}, {"role": "user", "content": "Write a JavaScript debounce function."}, {"role": "assistant", "content": "```javascript\nfunction debounce(fn, delay) {\n  let timer;\n  return (...args) => {\n    clearTimeout(timer);\n    timer = setTimeout(() => fn(...args), delay);\n  };\n}\n```"}]},
]

WINDOWS_USERS = ["alex", "morgan", "jordan", "taylor", "casey", "sam"]
GPU_SPECS = [
    ("NVIDIA GeForce RTX 3050", "6144 MiB"),
    ("NVIDIA GeForce RTX 3060", "12288 MiB"),
    ("NVIDIA GeForce RTX 4060", "8192 MiB"),
    ("NVIDIA GeForce RTX 4070", "12282 MiB"),
]
CPU_SPECS = [
    ("AMD Ryzen 7 5800H", 8, 16, 16),
    ("Intel(R) Core(TM) i7-12700H", 14, 20, 32),
    ("AMD Ryzen 5 7600", 6, 12, 32),
    ("Intel(R) Core(TM) i5-13600K", 14, 20, 32),
]
DOCUMENTS = [
    ("fs_write_docx", "Project_Notes.docx", "Project Notes", "Project Evo is a local-first coding assistant."),
    ("fs_write_pdf", "Hardware_Report.pdf", "Hardware Report", "Record only values verified by local hardware queries."),
    ("fs_write_csv", "Inventory.csv", "Hardware Inventory", [["Component", "Status"], ["GPU", "Queried locally"]]),
    ("fs_write", "README_notes.md", "Project Notes", "# Project Notes\n\nKeep this file concise and verify the saved path."),
    ("fs_write_docx", "Experiment_Log.docx", "Experiment Log", "Document each experiment with its measured result."),
]
BROWSER_PAGES = [
    ("https://example.com", "Example Domain", "Illustrative domain for documentation examples."),
    ("https://www.iana.org/help/example-domains", "Example Domains", "IANA explains reserved example domains."),
    ("https://docs.python.org/3/library/pathlib.html", "Python pathlib", "pathlib provides object-oriented filesystem paths."),
    ("https://docs.python.org/3/library/json.html", "Python JSON", "The json module encodes and decodes JSON data."),
    ("https://nodejs.org/en/learn/getting-started/introduction-to-nodejs", "Node.js Introduction", "Node.js runs JavaScript outside a web browser."),
]
ML_TASKS = [
    ("PyTorch CUDA check", "import torch\nprint(torch.cuda.is_available())", "print(torch.cuda.is_available())"),
    ("GAN tensor smoke test", "import torch\nfrom torch import nn\nmodel=nn.Sequential(nn.Linear(100,256),nn.ReLU(),nn.Linear(256,784))\nprint(model(torch.randn(2,100)).shape)", "print(model(torch.randn(2,100)).shape)"),
    ("CartPole environment check", "import gymnasium as gym\nenv=gym.make('CartPole-v1')\nobs,info=env.reset(seed=7)\nprint(obs.shape)\nenv.close()", "print(obs.shape)"),
    ("Q-learning update example", "q=0.0\nreward=1.0\nnext_value=0.5\nalpha=0.1\ngamma=0.99\nq += alpha * (reward + gamma * next_value - q)\nprint(round(q,4))", "print(round(q,4))"),
    ("CUDA matrix smoke test", "import torch\nx=torch.randn(128,128,device='cuda')\nprint((x @ x).shape)", "print((x @ x).shape)"),
]
GENERAL_TASKS = [
    ("Python", "count words in a string", "def word_count(text: str) -> int:\n    return len(text.split())"),
    ("Python", "merge overlapping intervals", "def merge_intervals(items):\n    merged = []\n    for start, end in sorted(items):\n        if merged and start <= merged[-1][1]:\n            merged[-1][1] = max(merged[-1][1], end)\n        else:\n            merged.append([start, end])\n    return merged"),
    ("Python", "perform binary search in a sorted list", "def binary_search(values, target):\n    lo, hi = 0, len(values)\n    while lo < hi:\n        mid = (lo + hi) // 2\n        if values[mid] < target:\n            lo = mid + 1\n        else:\n            hi = mid\n    return lo if lo < len(values) and values[lo] == target else -1"),
    ("Python", "remove duplicate values while preserving order", "def unique_in_order(values):\n    return list(dict.fromkeys(values))"),
    ("Python", "retry an operation up to three times", "def retry(operation, attempts=3):\n    last_error = None\n    for _ in range(attempts):\n        try:\n            return operation()\n        except Exception as error:\n            last_error = error\n    raise last_error"),
    ("JavaScript", "group an array of objects by a property", "const groupBy = (items, key) => items.reduce((groups, item) => {\\n  (groups[item[key]] ??= []).push(item);\\n  return groups;\\n}, {});"),
    ("JavaScript", "write a promise-based sleep helper", "const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));"),
    ("TypeScript", "write a type-safe clamp function", "function clamp(value: number, min: number, max: number): number {\\n  return Math.min(max, Math.max(min, value));\\n}"),
    ("TypeScript", "parse a numeric environment variable safely", "function readPort(value: string | undefined, fallback = 3000): number {\\n  const parsed = Number(value);\\n  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;\\n}"),
    ("Go", "count word frequencies", "func wordCounts(text string) map[string]int {\\n    counts := make(map[string]int)\\n    for _, word := range strings.Fields(text) { counts[word]++ }\\n    return counts\\n}"),
    ("Rust", "return the largest number in a slice", "fn largest(values: &[i32]) -> Option<i32> {\\n    values.iter().copied().max()\\n}"),
    ("SQL", "select each customer's latest order", "SELECT customer_id, MAX(created_at) AS latest_order\\nFROM orders\\nGROUP BY customer_id;"),
]


def append_tool_step(messages, name, arguments, result):
    call_id = f"call_{len(messages)}_{name}"
    messages.append({
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments)},
        }],
    })
    messages.append({"role": "tool", "tool_call_id": call_id, "content": result})


def build_expanded_evo_examples():
    expanded = []
    for index in range(36):
        username = WINDOWS_USERS[index % len(WINDOWS_USERS)]
        gpu, vram = GPU_SPECS[index % len(GPU_SPECS)]
        cpu, cores, threads, ram = CPU_SPECS[(index // 2) % len(CPU_SPECS)]
        desktop = f"C:\\Users\\{username}\\Desktop"
        messages = [
            {"role": "system", "content": f"Resolved Desktop path: {desktop}. Query local hardware; do not infer missing specifications."},
            {"role": "user", "content": "Check my NVIDIA GPU/VRAM, CPU, and installed RAM before answering."},
        ]
        append_tool_step(messages, "shell_exec", {
            "command": "nvidia-smi --query-gpu=name,memory.total --format=csv,noheader",
        }, f"{gpu}, {vram}")
        append_tool_step(messages, "shell_exec", {
            "command": "Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors",
        }, f"Name={cpu}; Cores={cores}; LogicalProcessors={threads}")
        append_tool_step(messages, "shell_exec", {
            "command": "Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory",
        }, f"TotalPhysicalMemory={ram * 1024 ** 3}")
        messages.append({
            "role": "assistant",
            "content": f"Local queries report {gpu} with {vram} of VRAM, a {cpu} ({cores} cores, {threads} logical processors), and {ram} GiB RAM.",
        })
        expanded.append({"messages": messages, "tools": [TOOLS["shell_exec"]]})

    doc_tools = [TOOLS[name] for name in ("fs_write_docx", "fs_write_pdf", "fs_write_csv", "fs_write")]
    for index in range(30):
        username = WINDOWS_USERS[index % len(WINDOWS_USERS)]
        tool_name, filename, title, content = DOCUMENTS[index % len(DOCUMENTS)]
        suffix = f"_{index + 1:02d}" if index >= len(DOCUMENTS) else ""
        filename = filename.replace(".", f"{suffix}.", 1)
        path = f"C:\\Users\\{username}\\Desktop\\{filename}"
        messages = [
            {"role": "system", "content": f"Resolved Desktop path: C:\\Users\\{username}\\Desktop. Use the user's exact requested filename."},
            {"role": "user", "content": f"Create {title} on my Desktop as {filename}."},
        ]
        if tool_name in {"fs_write_docx", "fs_write_pdf"}:
            arguments = {"path": path, "title": title, "body": content}
        elif tool_name == "fs_write_csv":
            arguments = {"path": path, "headers": content[0], "rows": content[1:]}
        else:
            arguments = {"path": path, "content": content}
        append_tool_step(messages, tool_name, arguments, "verified: true")
        messages.append({"role": "assistant", "content": f"Saved and verified {path}."})
        expanded.append({"messages": messages, "tools": doc_tools})

    browser_tools = [TOOLS[name] for name in ("browser_open_visible", "browser_extract_page", "fs_write_docx")]
    for index in range(25):
        username = WINDOWS_USERS[index % len(WINDOWS_USERS)]
        url, title, summary = BROWSER_PAGES[index % len(BROWSER_PAGES)]
        filename = f"Web_Research_{index + 1:02d}.docx"
        path = f"C:\\Users\\{username}\\Desktop\\{filename}"
        messages = [
            {"role": "system", "content": f"Resolved Desktop path: C:\\Users\\{username}\\Desktop. Browser extraction should be one pass: open, extract, save."},
            {"role": "user", "content": f"Open {url}, summarize the page, and save it to my Desktop as {filename}."},
        ]
        append_tool_step(messages, "browser_open_visible", {"url": url}, "Page opened.")
        append_tool_step(messages, "browser_extract_page", {}, f"{title}: {summary}")
        append_tool_step(messages, "fs_write_docx", {
            "path": path, "title": title, "body": summary,
        }, "verified: true")
        messages.append({"role": "assistant", "content": f"Extracted the page once and saved {path}."})
        expanded.append({"messages": messages, "tools": browser_tools})

    ml_tools = [TOOLS["fs_write"], TOOLS["shell_exec"]]
    for index in range(25):
        username = WINDOWS_USERS[index % len(WINDOWS_USERS)]
        title, code, output = ML_TASKS[index % len(ML_TASKS)]
        filename = f"ml_experiment_{index + 1:02d}.py"
        desktop = f"C:\\Users\\{username}\\Desktop"
        project = f"{desktop}\\evo-project"
        path = f"{project}\\{filename}"
        messages = [
            {"role": "system", "content": f"Resolved Desktop path: {desktop}. Write the requested script, execute it, and report only observed output."},
            {"role": "user", "content": f"Create and run a {title} script in my project folder."},
        ]
        append_tool_step(messages, "fs_write", {"path": path, "content": code}, "verified: true")
        append_tool_step(messages, "shell_exec", {
            "command": f"python {filename}", "cwd": project,
        }, output)
        messages.append({"role": "assistant", "content": f"Created and ran {filename}; the observed output was: {output}"})
        expanded.append({"messages": messages, "tools": ml_tools})

    for index in range(10):
        username = WINDOWS_USERS[index % len(WINDOWS_USERS)]
        desktop = f"C:\\Users\\{username}\\Desktop"
        missing = f"{desktop}\\missing-project-{index + 1:02d}"
        project = f"{desktop}\\evo-project"
        filename = f"test_{index + 1:02d}.py"
        messages = [
            {"role": "system", "content": f"Resolved Desktop path: {desktop}. If a command fails, inspect the error and verify a corrected path before retrying."},
            {"role": "user", "content": f"Run python {filename} in {missing} and recover if that folder is missing."},
        ]
        append_tool_step(messages, "shell_exec", {
            "command": f"python {filename}", "cwd": missing,
        }, "Error: working directory does not exist.")
        append_tool_step(messages, "shell_exec", {
            "command": f"Get-ChildItem -Name {desktop}",
        }, "evo-project")
        append_tool_step(messages, "shell_exec", {
            "command": f"python {filename}", "cwd": project,
        }, "Script completed successfully.")
        messages.append({"role": "assistant", "content": f"The original directory was missing. I verified the project folder and reran the command successfully from {project}."})
        expanded.append({"messages": messages, "tools": [TOOLS["shell_exec"]]})

    return expanded


def build_general_examples(target_count):
    examples = []
    phrasings = [
        "Implement a solution to {task}.",
        "Show a concise, robust example that can {task}.",
        "Write a reusable function to {task}.",
        "How would you {task}? Include a small implementation.",
        "Please provide a clear implementation to {task}.",
    ]
    for index in range(target_count):
        language, task, code = GENERAL_TASKS[index % len(GENERAL_TASKS)]
        prompt = phrasings[(index // len(GENERAL_TASKS)) % len(phrasings)].format(task=task)
        examples.append({
            "messages": [
                {"role": "system", "content": f"Provide correct, readable {language} code and state important edge cases."},
                {"role": "user", "content": prompt},
                {"role": "assistant", "content": f"```{language.lower()}\n{code}\n```"},
            ],
        })
    return examples


def read_jsonl(path):
    rows = []
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                row = json.loads(line)
                if not isinstance(row, dict) or "messages" not in row:
                    raise ValueError(f"Invalid general example in {path}: {line[:120]!r}")
                rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser(description="Build a valid Project Evo ChatML/OpenAI tool-calling dataset.")
    parser.add_argument("--output", default=str(Path(__file__).with_name("evo_dataset.jsonl")))
    parser.add_argument("--general", nargs="*", default=[], help="Optional JSONL files containing general coding examples.")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    base_evo = [
        json.loads(json.dumps(row).replace("ARAVPALSULE", WINDOWS_USERS[index % len(WINDOWS_USERS)]))
        for index, row in enumerate(EVO)
    ]
    evo = base_evo + build_expanded_evo_examples()
    general_target = max(1, round(len(evo) * 3 / 7))
    optional_general = []
    for path in args.general:
        optional_general.extend(read_jsonl(path))
    optional_count = min(len(optional_general), general_target // 2)
    optional_selected = random.Random(args.seed).sample(optional_general, optional_count)
    general = build_general_examples(general_target - optional_count) + optional_selected
    rows = evo + general
    random.Random(args.seed).shuffle(rows)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"Wrote {len(evo)} Evo trajectories and {len(general)} general examples ({len(rows)} rows) to {output}")


if __name__ == "__main__":
    main()
