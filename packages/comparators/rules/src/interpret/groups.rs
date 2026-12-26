//! The groups of identical changes: the default rule's
//! ([`projections_comparator_default::groups`]), tightened by the file's
//! `groups` section. A file only tightens: `where` keeps changes apart and
//! `key` splits groups, so every group is one the default rule allows.

use super::classify::{bind_change, bind_items};
use crate::Comparator;
use crate::core::Change;
use crate::eval::{bind, evaluate, json, run};
use crate::sides::Sides;
use crate::value::list;
use cel::{Context, Value as Cel};
use projections_comparator_default::groups::{identical, tightened};
use projections_engine::{Extraction, Failure, Group};
use serde_json::Value;
use std::collections::HashMap;

impl Comparator {
    /// The comparison's groups: the default rule's over `listed`, the
    /// changes as the comparison lists them, tightened by `groups`.
    pub(super) fn groups(
        &self,
        staged: &Context,
        [before, after]: [&Extraction; 2],
        sides: &Sides,
        changes: &[Change],
        listed: &[projections_engine::Change],
        annotations: &HashMap<String, Cel>,
    ) -> Result<Vec<Group>, Failure> {
        let Some(section) = &self.rules.groups else {
            return Ok(identical(before, after, listed));
        };
        let mut scope = staged.new_inner_scope();
        bind(&mut scope, &section.variables)?;
        let items = section.reads_items.then_some(sides);
        let by_id: HashMap<&str, &Change> = changes.iter().map(|change| (change.id.as_str(), change)).collect();
        let mut groups = tightened(before, after, listed, |listed| {
            let change = by_id[listed.id.as_str()];
            let mut child = scope.new_inner_scope();
            bind_change(&mut child, change);
            if let Some(items) = &items {
                bind_items(&mut child, items, change);
            }
            child.add_variable_from_value("annotation", annotations.get(&change.id).cloned().unwrap_or(Cel::Null));
            if let Some(when) = &section.when {
                match run(&child, when)? {
                    Cel::Bool(true) => {}
                    Cel::Bool(false) => return Ok(None),
                    _ => return Err(when.fail("rules-evaluation", "Expected a bool")),
                }
            }
            match &section.key {
                Some(key) => json(key, &run(&child, key)?).map(Some),
                None => Ok(Some(Value::Null)),
            }
        })?;
        if let Some(summary) = &section.summary {
            for group in &mut groups {
                let members = list(group.changes.iter().map(|id| by_id[id.as_str()].to_cel()));
                match evaluate(&scope, &[("members", members)], summary)? {
                    Cel::Null => {}
                    Cel::String(text) => group.summary = Some(text.as_ref().clone()),
                    _ => {
                        return Err(summary.fail(
                            "rules-evaluation",
                            &format!("Expected a string or null summary for group {}", group.id),
                        ));
                    }
                }
            }
        }
        Ok(groups)
    }
}
