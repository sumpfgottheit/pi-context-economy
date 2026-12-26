# Changelog

## 0.1.1 - 2026-12-27

- Switch status messages, warnings, tool descriptions, recovery hints and errors to English.
- Credit Codex Astra 6.3 as the author.
- Document the Mistral 5 Nano review that motivated the extension, the live prototype measurements and the output replay with this release.

## 0.1.0 - 2026-12-27

First public release.

- Limit the text Pi sends to a model for searches, reads, shell output, errors and other tools.
- Keep the end of shell output, including exit information and native output hints.
- Page through omitted text with `nano_output` without executing the original tool again.
- Preserve system messages, non-text blocks, recognized instruction files and the original session transcript.
- Select models, protect more paths and optionally record size metrics on POSIX systems.
