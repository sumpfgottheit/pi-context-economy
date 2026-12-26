# Contributing

For a bug report, include the Pi version, Node.js version, OS, expected result and a small synthetic example. For sensitive reports use [private disclosure](SECURITY.md).

Run the checks on Linux with Node.js 22.19+ or 24.

```sh
npm ci --ignore-scripts
npm run check
npm pack --dry-run --ignore-scripts
```

The unit tests cover the output projection, byte offsets and session lifecycle. The integration test loads this directory as a Pi package in an isolated agent directory without calling a model.

For changes to how content is cut or restored, include a regression test with multibyte text. Preserve tool-call associations and avoid writes to the project directory.
