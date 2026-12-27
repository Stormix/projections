//! Trial definitions a runner adds to what each revision defines: explore's candidates.

use anyhow::{Context, Result};
use serde_json::Value;
use std::sync::Arc;

use super::{Runner, artifact};

impl Runner {
    /// Adds trial definitions (each validated) that every revision defines
    /// unless its own definitions use the same ID: explore's candidates.
    pub fn with_trials(mut self, trials: Vec<Value>) -> Result<Self> {
        let trials = trials
            .iter()
            .map(|trial| {
                artifact::validate_definition(trial).with_context(|| {
                    format!(
                        "The trial definition {} is invalid",
                        trial["id"].as_str().unwrap_or("without an ID")
                    )
                })
            })
            .collect::<Result<Vec<_>>>()?;
        self.trials = Arc::new(trials);
        Ok(self)
    }

    /// This runner without trial definitions: only what the repository defines.
    pub fn without_trials(&self) -> Self {
        let mut runner = self.clone();
        runner.trials = Arc::new(Vec::new());
        runner
    }

    /// The trial definitions this runner adds.
    pub fn trials(&self) -> &[Value] {
        &self.trials
    }
}
