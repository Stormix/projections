Reviews an existing GitHub pull request: acquires its base and head commits in
isolation and compares every projection the base defines, without running
repository code. It reads only the definitions committed at the pull request's
merge base and head, never this checkout's working tree, so commit a
projection's definition to the base branch to review pull requests with it. Uses
the GitHub CLI (gh) for access.
