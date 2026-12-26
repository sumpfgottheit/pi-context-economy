# Security

Please [report a vulnerability privately](https://github.com/sumpfgottheit/pi-context-economy/security/advisories/new). Include a minimal synthetic example, Pi version, Node.js version, operating system and relevant settings. Avoid real session logs, credentials and confidential file contents.

The maintainer accepts reports for the latest release.

## What the extension can access

Like other Pi extensions, it runs inside Pi with the permissions of that process. It changes the model's view of tool results. It does not redact secrets or enforce access control. Pi still receives and can persist the original result. Omitted text can be requested by the model through `nano_output` while the result is in context. The reader accepts a session reference and an offset, never a command or file path.

Optional metrics include model identifiers and output sizes. They are off by default. Keep the Pi agent directory private. Review trusted project settings before loading a project.

Report issues with nonsensitive steps to reproduce. Never attach a real Pi agent directory.
