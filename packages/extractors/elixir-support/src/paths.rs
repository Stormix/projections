//! What the Elixir built-ins' Rust crates check of a declared path before any program runs, as the Elixir libraries
//! check it (`Projections.Elixir.Paths.normalize/1`), so an invalid input fails the same way without Elixir.

/// Whether `path`, relative to the project, leaves it: it starts with a separator (`/`, and on Windows also `\`),
/// holds a NUL, holds a `:` on Windows (a drive, `C:\x`, or an alternate data stream), or has a `..` with nothing
/// before it to resolve against. The separators and drives are the SDK's (`projections_extractor_sdk`'s paths).
pub fn leaves_project(path: &str) -> bool {
    leaves_project_on(path, cfg!(windows))
}

/// [`leaves_project`] with Windows' separators and drives (`windows`) or every other system's.
fn leaves_project_on(path: &str, windows: bool) -> bool {
    let separators: &[char] = if windows { &['/', '\\'] } else { &['/'] };
    if path.contains('\0') || path.starts_with(separators) || (windows && path.contains(':')) {
        return true;
    }
    let mut depth = 0usize;
    for segment in path.split(separators) {
        match segment {
            "" | "." => {}
            ".." if depth == 0 => return true,
            ".." => depth -= 1,
            _ => depth += 1,
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::leaves_project_on;

    #[test]
    fn an_inner_dot_dot_stays_and_an_outward_one_leaves() {
        for windows in [false, true] {
            for path in ["lib", "./lib/", "web/../lib", "lib/./shop//x", "."] {
                assert!(!leaves_project_on(path, windows), "{path} (windows: {windows})");
            }
            for path in ["../shared", "lib/../../shared", "/lib", "lib/\0x"] {
                assert!(leaves_project_on(path, windows), "{path} (windows: {windows})");
            }
        }
    }

    #[test]
    fn on_windows_a_backslash_separates_and_a_drive_leaves() {
        assert!(!leaves_project_on("lib\\x\\y.ex", true));
        assert!(!leaves_project_on(".\\lib\\..\\web", true));
        assert!(leaves_project_on("..\\x", true));
        assert!(leaves_project_on("C:\\x", true));
        assert!(leaves_project_on("\\lib", true));
        // Elsewhere, `\` and `:` are characters of a name.
        assert!(!leaves_project_on("..\\x", false));
        assert!(!leaves_project_on("C:\\x", false));
    }
}
