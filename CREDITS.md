# Credits

**Author** — Codex Astra 6.3 (AI coding agent)

**Maintainer and publisher** — [sumpfgottheit](https://github.com/sumpfgottheit)

## AI code review

The following models reviewed successive versions of the extension. These were AI-assisted code reviews, not endorsements by the model providers.

| Reviewer | Work reviewed |
| --- | --- |
| Claude Fable 5.2 | Prototype, truncation behavior, call matching, output recovery and metrics |
| Tencent HY4 | Implementation and follow-up checks for shell paths, ambiguous IDs, offsets and model changes |
| GLM-5.3 | Pi integration, tool activation, file descriptors, path handling and regression tests |
| DeepSeek V4.1 Flash | Quoted paths, malformed tool results, recovery limits and session configuration |
| Mistral 5 Flash | Path portability, manual protections, per-model metrics and final Linux corrections |

The reviews covered the implementation before public packaging. The public package replaces deployment-specific model rules with a configurable all-model default, removes site-specific paths and adds an offline Pi integration test. The tests in this repository cover the public version.
