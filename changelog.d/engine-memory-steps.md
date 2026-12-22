---
section: viewer
---

- **The engine grows its memory in larger steps** (#1642). When the engine's allocator runs out of memory it now at least doubles it, up to 64 MiB at a time, instead of adding about one page. The JavaScript engine that pull request artifact pages run in GitHub's preview copies its whole heap on every grow, so a large comparison now copies it a few times instead of hundreds. This replaces the spare capacity added in 0.12.0 (#1601), so the memory's reported size and its buffer agree again. The WebAssembly engine may now hold up to 64 MiB more memory than it uses. Thanks to @ShlomoCode for the analysis and measurements (#1511).
