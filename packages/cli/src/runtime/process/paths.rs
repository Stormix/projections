//! Git commands given a list of paths, however long: split across command lines the system accepts.

use std::path::Path;

use anyhow::{Context, Result};

use crate::runtime::Runner;

impl Runner {
    /// [`Runner::git_with`] with `paths` after `--`, run as often as it takes to keep each command line within
    /// [`PATH_ARGUMENT_BYTES`](crate::runtime::constants::PATH_ARGUMENT_BYTES): a scope's tens of thousands of files would
    /// exceed the system's limit on one ("Argument list too long"). Each run's output follows the last's, so `args`
    /// must be a command that answers per path (`ls-files`, `ls-tree`, `status`, `hash-object`, `add`), and a path
    /// two runs both match, a directory and a file inside it, is listed twice. `maximum` bounds their output together.
    /// No `paths` is one run with none after `--`, which Git reads as every path.
    pub fn git_paths(&self, root: &Path, args: &[&str], paths: &[&str], maximum: usize, extra: &[(&str, &str)]) -> Result<Vec<u8>> {
        let mut output = Vec::new();
        for chunk in path_chunks(paths, crate::runtime::constants::PATH_ARGUMENT_BYTES) {
            let mut arguments = args.to_vec();
            arguments.push("--");
            arguments.extend(chunk);
            let remaining = maximum.checked_sub(output.len()).context("Git output limit exceeded")?;
            output.extend(self.git_with(root, &arguments, None, remaining, extra)?);
        }
        Ok(output)
    }
}

/// `paths` in order, split into runs of at most `budget` bytes of command line each (a longer path alone): one empty
/// run when there are none.
pub(super) fn path_chunks<'a>(paths: &'a [&'a str], budget: usize) -> Vec<&'a [&'a str]> {
    let mut chunks = Vec::new();
    let (mut start, mut used) = (0, 0);
    for (index, path) in paths.iter().enumerate() {
        let cost = path.len() + crate::runtime::constants::PATH_ARGUMENT_OVERHEAD;
        if index > start && used + cost > budget {
            chunks.push(&paths[start..index]);
            (start, used) = (index, 0);
        }
        used += cost;
    }
    chunks.push(&paths[start..]);
    chunks
}
