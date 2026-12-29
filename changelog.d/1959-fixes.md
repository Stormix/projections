---
section: fixes
---

- **The PHP extractor SDK's read errors name the file as the repository does** (#1959). A file that can't be read, or that is over its size bound, is named by its repository-relative path, in the words a read from Git objects uses (`Cannot read extractor input src/Big.php: exceeds 33554432 bytes`), never by where it was read, so a read from the runner's private copy with no links in it says the same on every run.
