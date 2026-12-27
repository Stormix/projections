# The failure's log

The whole error of an extraction that fails, kept on your own machine. How a
failure is said, and where, is in
[failures and warnings](extractors.md#failures-and-warnings).

Outside CI (no `GITHUB_ACTIONS=true`, and no `CI` set to anything but `0` or
`false`), the CLI writes each failed extraction's whole error to a file of its
own, and the failure, shared or in the CLI's own report, names it from `~`: how
the run's log says the failure, then everything the extractor wrote to stderr as
the runner kept it (its last 1 MiB), with the credentials of URLs removed, as
the run's log has them. If the extractor wrote nothing to stderr, the file says
so. The files are in the per-user cache's `logs/` directory
(`~/Library/Caches/projections/logs/` on macOS,
`$XDG_CACHE_HOME/projections/logs/`, by default `~/.cache/projections/logs/`, on
Linux, and `%LOCALAPPDATA%\projections\logs\` on Windows, or under
`PROJECTIONS_CACHE_DIR`), named by when the extraction started, the projection
and the extractor (`2026-12-20T10-49-59Z-api-typescript-public-api.log`). Only
you can read them (the directory is mode 700 and each file 600 on Unix), and the
directory keeps the latest 32 logs and none older than 14 days. Nothing is sent
anywhere. If the file can't be written, the failure names the run's log instead,
and the extraction fails as it would have anyway. A built-in that cuts a tool's
output says where all of it is:
`[34 more lines of output omitted; the whole error is in the run's log]`. It
writes all the tool said to stderr too, so locally that's in the file the
failure names.
