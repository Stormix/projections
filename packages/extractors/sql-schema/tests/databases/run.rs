//! What running a case in a database gives, and running the programs that do it.

use crate::shape::Shape;
use std::process::Command;

/// A case run in a database: the schema it has after, and each statement it rejected, by file.
pub struct Ran {
    pub shape: Shape,
    pub errors: Vec<String>,
}

/// What `command` writes, when it succeeds; a failure stops the test with what it wrote to standard error.
pub fn output(command: &mut Command) -> String {
    let out = command
        .output()
        .unwrap_or_else(|error| panic!("{:?} doesn't start: {error}", command.get_program()));
    assert!(
        out.status.success(),
        "{:?} {:?} fails: {}",
        command.get_program(),
        command.get_args().collect::<Vec<_>>(),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// Whether `program` starts and succeeds with `--version`.
pub fn runs(program: &std::path::Path) -> bool {
    Command::new(program)
        .arg("--version")
        .output()
        .is_ok_and(|out| out.status.success())
}
