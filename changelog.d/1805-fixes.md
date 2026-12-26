---
section: fixes
---

- **The Python extractor SDK passes the offline variables to the tools it runs** (#1805). In an `--offline` run, `request.run` dropped the variables the runner sets to keep tools off the network (`PIP_NO_INDEX`, `UV_OFFLINE`, `npm_config_offline`, `GIT_NO_LAZY_FETCH` and the rest), which the Rust, Go and .NET SDKs pass. It now passes them too, so a tool a Python extractor runs downloads nothing where it can help it.
