---
section: fixes
---

- **The pull request comment shows the best comparison, whatever order runs finish in.** Each comparison is ranked in one order (the current head, then the newer base, then the more complete comparison, then the newer run and attempt), and a comparison writes or deletes the comment only when the comment doesn't record a better one. A late comparison of an older run, of an earlier attempt, or of a base branch run's earlier attempt no longer replaces a newer one or brings back a comment a newer one deleted. An older run finishing after a newer one no longer cancels the newer run's comparison, and a comment no longer waits for a base run that has finished or a base the branch has moved on from.
