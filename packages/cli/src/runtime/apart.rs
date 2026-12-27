//! Running an extractor again reading apart: one whose input is too large to read at once fails asking for it
//! (`projections_extractor_sdk::apart`), and is run once more so, with a fresh timeout of the same size.

use anyhow::Result;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

use super::Runner;

impl Runner {
    /// Runs the extractor; one that fails asking to be read apart (`projections_extractor_sdk::apart`) is run once
    /// more so, with a fresh timeout of the same size: the first run spent its time finding it couldn't read at once.
    pub(super) fn run_request_in(
        &self,
        definition: &Value,
        argv: &[String],
        request: Value,
        root: &Path,
        program: &Path,
        running: Option<&Path>,
    ) -> Result<(Value, Vec<projections_extractor_sdk::Diagnostic>)> {
        match self.run_attempt(
            definition,
            argv,
            request.clone(),
            super::extract::Site { root, program, running },
            BTreeMap::new(),
        ) {
            Err(error) if asks_to_read_apart(&error) => {
                // Its failure is never shown: the run again is the one that counts.
                super::failure_log::forget(&error);
                let apart = BTreeMap::from([(projections_extractor_sdk::apart::READ_APART.to_owned(), "1".to_owned())]);
                self.run_attempt(definition, argv, request, super::extract::Site { root, program, running }, apart)
                    .map_err(|error| apart_advice(definition, error))
            }
            result => result,
        }
    }
}

/// Whether an extractor's failure asks to be run again reading apart: its failure report's first code says so.
fn asks_to_read_apart(error: &anyhow::Error) -> bool {
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .filter_map(|failure| projections_extractor_sdk::read_failure_report(&failure.stdout))
        .any(|(failed, _)| projections_extractor_sdk::apart::asks_to_read_apart(&failed))
}

/// What an extractor run again reading apart says when it runs out of time: that it had a fresh timeout for its
/// parts, and the part it was reading, as it announced it on stderr (`projections_extractor_sdk::apart`).
pub(super) fn apart_advice(definition: &Value, error: anyhow::Error) -> anyhow::Error {
    match error.downcast::<super::ProcessFailure>() {
        Ok(mut failure) if failure.timed_out => {
            let timeout = super::timeout_ms(definition);
            let stderr = String::from_utf8_lossy(&failure.stderr);
            let reading = projections_extractor_sdk::apart::last_part(&stderr)
                .map(|part| format!(" It ran out of time reading {part}."))
                .unwrap_or_default();
            failure.message.push_str(&format!(
                ". It couldn't read everything at once, so it was run again reading its parts one at a time, with a fresh {timeout} ms.{reading}"
            ));
            failure.into()
        }
        Ok(failure) => failure.into(),
        Err(error) => error,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn a_failure_report_asking_to_read_apart_is_recognised() {
        let failure = |stdout: serde_json::Value| {
            anyhow::Error::from(super::super::ProcessFailure {
                message: "projections exited with 1".into(),
                stdout: stdout.to_string().into_bytes(),
                stderr: Vec::new(),
                timed_out: false,
                overflow: None,
                runner_git: false,
                log: None,
                printed: Vec::new(),
            })
            .context("Extractor typescript-public-api failed")
        };
        let asking = projections_extractor_sdk::failure_report(
            projections_extractor_sdk::apart::retry_apart("Out of memory")
                .downcast_ref::<projections_extractor_sdk::Failed>()
                .unwrap(),
            &[],
        );
        assert!(super::asks_to_read_apart(&failure(asking)));
        assert!(!super::asks_to_read_apart(&failure(
            json!({"protocolVersion": 0, "failure": {"summary": "TS2353"}})
        )));
    }

    #[test]
    fn an_extractor_read_apart_that_times_out_says_which_part_it_was_reading() {
        let definition = json!({"id": "api", "extractor": "typescript-public-api", "execution": {"timeoutMs": 240_000}});
        let failure = super::super::ProcessFailure {
            message: "projections timed out after 240000 ms".into(),
            stdout: Vec::new(),
            stderr: b"Reading apart: packages/a/tsconfig.json (1 of 3)\nwarning: slow\nReading apart: packages/b/tsconfig.json (2 of 3)\n"
                .to_vec(),
            timed_out: true,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        };
        let error = super::apart_advice(&definition, failure.into());
        // As an extraction's diagnostic: the runner's timeout, the fresh budget and the part, never a progress line.
        let reason = super::super::diagnostics::diagnostic(&error)["message"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(reason.contains("timed out after 240000 ms"), "{reason}");
        assert!(
            reason.contains("It ran out of time reading packages/b/tsconfig.json (2 of 3)."),
            "{reason}"
        );
        let message = format!("{error:#}");
        assert!(message.contains("with a fresh 240000 ms"), "{message}");
        assert!(
            message.contains("It ran out of time reading packages/b/tsconfig.json (2 of 3)."),
            "{message}"
        );
        // A failure that isn't a timeout is told by its error line, never by a part it announced.
        let failed = super::super::ProcessFailure {
            message: "projections exited with 1".into(),
            stdout: Vec::new(),
            stderr: b"Reading apart: packages/a/tsconfig.json (1 of 3)\nError: Cannot find module 'typescript'\n".to_vec(),
            timed_out: false,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        };
        let failed = anyhow::Error::from(failed);
        assert_eq!(super::super::diagnostics::detail(&failed), "Error: Cannot find module 'typescript'");
        // Shared, it says how the extractor exited, not what it wrote.
        let reason = super::super::diagnostics::diagnostic(&failed)["message"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(reason.starts_with("projections exited with 1. It didn't report why"), "{reason}");
        // Any other failure is as it was.
        let other = format!("{:#}", super::apart_advice(&definition, anyhow::anyhow!("TS2353")));
        assert_eq!(other, "TS2353");
    }
}
