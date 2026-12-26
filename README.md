# Pi Context Economy

[![CI](https://github.com/sumpfgottheit/pi-context-economy/actions/workflows/ci.yml/badge.svg)](https://github.com/sumpfgottheit/pi-context-economy/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sumpfgottheit/pi-context-economy)](https://github.com/sumpfgottheit/pi-context-economy/releases)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Keep long tool results out of the model's working context while retaining the details for follow-up questions. This extension for [Pi](https://pi.dev) shows a bounded preview and lets the model read omitted text from memory.

For example, a build may print thousands of lines. The model sees the start and end, including the final status, plus a reference to the omitted output. It can inspect the middle without rerunning the build. The extension makes no extra model calls.

## Why this extension exists

A local **Mistral 5 Nano (95B)** session in Pi 1.12.0 was asked to review a plan across several repositories. In 32 minutes it made 156 tool calls and filled its 262,144-token context window enough to trigger compaction twice. The run was stopped before it delivered a verdict. Searches and large file reads accounted for much of the accumulated text.

The goal was to keep enough evidence in view to finish the review. Cutting off a command's final lines can hide the very failure the model needs to diagnose, so the extension keeps the tail and offers a way to read the missing text.

### What we measured

**Same outputs, smaller previews.** We replayed the original 156 tool results through v0.1.1 with the default settings. It shortened 64 results. Counting each result once, including recovery hints, the model-facing text went from 1,810,533 to 647,197 UTF-8 bytes, a **64.3% reduction**. This offline replay measures text size only. It cannot predict how many follow-up calls a model will make.

**Live runs with the prototype.** We repeated the review on Mistral 5 Nano with the same prompt encouraging targeted searches and short file reads. Both variants used that prompt. Only the second added the prototype's 4 KiB search and 8 KiB shell and file limits.

| Reasoning | Metric | Prompt alone | Prompt + limits | Reduction |
| --- | --- | ---: | ---: | ---: |
| High | Uncached input tokens | 187,139 | 127,582 | 31.8% |
| High | Peak context tokens | 247,208 | 175,572 | 29.0% |
| Max | Uncached input tokens | 149,449 | 95,278 | 36.2% |
| Max | Peak context tokens | 200,832 | 145,299 | 27.7% |

**Review quality held up in the Max example.** With 36.2% fewer uncached input tokens, the answer scored **5/6** on the same six review criteria, up from **4/6** with the prompt alone. It flagged, for example, that a new release could recreate a documentation archive after cleanup. At High, the score fell from 3.5/6 to 3/6.

These are single runs per setting, measured up to the final answer. The max run with limits finished in 18:12 versus 19:13 without them, despite making 111 tool calls instead of 102. The model chose different searches across runs. Results depend on the task and model, and the extension does not add the research prompt.

## Install from GitHub

Tested on Linux with Pi 1.12.0 and Node.js 22.19+ or 24. Review the [source](src) before installing an extension.

```sh
pi install git:github.com/sumpfgottheit/pi-context-economy@v0.1.1
```

Restart Pi or run `/reload`. The package is active for all models by default. To try it for one session first, use:

```sh
pi -e git:github.com/sumpfgottheit/pi-context-economy@v0.1.1
```

To remove the pinned installation:

```sh
pi remove git:github.com/sumpfgottheit/pi-context-economy@v0.1.1
```

## How much text reaches the model?

| Result | Default budget | Preview |
| --- | ---: | --- |
| Search, grep, find, ls | 4 KiB | Start and end |
| Shell | 8 KiB | Start and end |
| File read | 8 KiB | Start, with the next line number when possible |
| Other tools, including MCP and codemode | 8 KiB | Start and end |
| Error | 16 KiB | Extra space for the end |

Each budget applies to the combined UTF-8 text of **one result**, including the recovery hint. Images retain their positions. System messages, the original tool calls and Pi's saved session history stay intact. The UI can show more text than the model sees. For user-initiated `!` commands, the budget covers the output. Pi adds the command and exit information separately.

### Recover omitted text

Pi exposes `nano_output` to the model when the extension is active. The preview includes a reference and the next UTF-8 byte position. A tool call looks like this:

```json
{ "ref": "0123456789abcdefabcd", "byteOffset": 4800 }
```

Use the values in the actual preview. The example reference is illustrative. `byteOffset` starts at zero. Pi's built-in `read` uses a one-based **line number** called `offset` instead. A page is limited by `readMaxBytes`, including its continuation marker. Recovered pages are not truncated a second time.

The reader cannot open files or execute commands. Only text from currently shortened results is available. If Pi or a tool discarded content before returning it, this extension cannot recover it. Native full-output paths are retained where space permits. Never repeat a state-changing command just to recover missing output.

## Configuration

No configuration is required. Add `contextEconomy` to `~/.pi/agent/settings.json` or to a trusted project's `.pi/settings.json` and reload Pi. These are the defaults:

```json
{
  "contextEconomy": {
    "enabled": true,
    "models": ["*"],
    "searchMaxBytes": 4096,
    "bashMaxBytes": 8192,
    "readMaxBytes": 8192,
    "otherMaxBytes": 8192,
    "errorMaxBytes": 16384,
    "preserveErrors": false,
    "preserveInstructions": true,
    "protectedFiles": [],
    "protectedRoots": [],
    "metrics": false
  }
}
```

- Set `enabled` to `false` to disable the extension. To restrict it to specific models, replace `["*"]` with exact Pi IDs such as `["example/small"]`. Matching uses the model selected in Pi. A gateway may route requests to a different backend.
- Byte limits must be integers of at least 1,024. Invalid settings disable the extension for the session. Set `preserveErrors` to `true` for full error results.
- By default, direct reads of common instruction files, skills and Pi prompts are protected. Add paths to `protectedFiles` and directories to `protectedRoots`. Paths can be absolute, relative to the working directory or start with `~/`. Explicit protections remain in effect with `preserveInstructions` set to `false`.
- Shell detection is heuristic. Quoting, scripts, aliases and symlinks can complicate detection. Prefer Pi's `read` tool for instructions.
- If the reader is unavailable, the extension leaves tool results alone. Results with missing, ambiguous or mismatched call IDs also pass through unchanged.

## Privacy and limitations

The extension uses in-memory recovery and does not write full-output copies. Enabling `metrics` appends sizes, categories, model, time, schema version and skip reasons to `pi-context-economy-metrics.jsonl` in Pi's agent directory. No commands, output text, file paths or call IDs are logged there. Results are counted once per model until reload. Metrics require POSIX file protection. If writing fails, measurement pauses and output limiting continues.

This is **not a secret filter**. The original transcript may contain sensitive data. Pi may still estimate compaction pressure from the original output. Multiple recovery calls can grow context again. The extension does not alter Pi's compaction thresholds.

See [security](SECURITY.md) for private reporting and [contributing](CONTRIBUTING.md) for the offline test setup.

## Credits and license

**Author** — Codex Astra 6.3 (AI coding agent)

**AI reviewers** — Claude Fable 5.2, Tencent HY4, GLM-5.3, DeepSeek V4.1 Flash and Mistral 5 Flash

[Review scope](CREDITS.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
