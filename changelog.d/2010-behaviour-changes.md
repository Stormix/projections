---
section: behaviour-changes
---

- **Tools a Rust SDK extractor runs are never found in a relative `PATH` directory** (#2010). A relative entry such as `bin` or `node_modules/.bin` was searched from where the tool ran; name the directory by its absolute path instead. Under `--trust` on Windows, a tool installed as a batch file (`npm.cmd`), which `projections doctor` already counted, now starts.
