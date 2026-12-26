# Pi Context Economy

[![CI](https://github.com/sumpfgottheit/pi-context-economy/actions/workflows/ci.yml/badge.svg)](https://github.com/sumpfgottheit/pi-context-economy/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sumpfgottheit/pi-context-economy)](https://github.com/sumpfgottheit/pi-context-economy/releases)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Keep long tool results out of the model's working context while retaining the details for follow-up questions. This extension for [Pi](https://pi.dev) shows a bounded preview and lets the model read omitted text from memory.

For example, a build may print thousands of lines. The model sees the start and end, including the final status, plus a reference to the omitted output. It can inspect the middle without rerunning the build. The extension makes no extra model calls.

## Install from GitHub

Tested on Linux with Pi 1.12.0 and Node.js 22.19+ or 24. Review the [source](src) before installing an extension.

```sh
pi install git:github.com/sumpfgottheit/pi-context-economy@v0.1.0
```

Restart Pi or run `/reload`. The package is active for all models by default. To try it for one session first, use:

```sh
pi -e git:github.com/sumpfgottheit/pi-context-economy@v0.1.0
```

To remove the pinned installation:

```sh
pi remove git:github.com/sumpfgottheit/pi-context-economy@v0.1.0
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

Operator-facing messages are in German. See [security](SECURITY.md) for private reporting and [contributing](CONTRIBUTING.md) for the offline test setup.

## Credits and license

**Author** — OpenAI Codex (AI coding agent)

**AI reviewers** — Claude Fable 5.2, Tencent HY4, GLM-5.3, DeepSeek V4.1 Flash and Mistral 5 Flash

[Review scope](CREDITS.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
