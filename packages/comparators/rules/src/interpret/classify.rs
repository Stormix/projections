use crate::Comparator;
use crate::core::Change;
use crate::eval::{Vars, bind, run};
use crate::rules::Classify;
use crate::sides::Sides;
use crate::value::{self, list};
use cel::{Context, Value as Cel};
use projections_engine::Failure;

impl Comparator {
    /// Runs `classify` over every change that isn't only expected variation,
    /// setting summaries and returning the annotations by change ID.
    pub(super) fn classify(
        &self,
        classify: &Classify,
        scope: &Context,
        sides: &Sides,
        changes: &mut [Change],
        pairs: &Cel,
        change_of: &Cel,
    ) -> Result<Vec<(String, Cel)>, Failure> {
        let all = if self.uses("changes") {
            list(changes.iter().map(Change::to_cel))
        } else {
            Cel::Null
        };
        let stage = Vars::new([("changes", all), ("pairs", pairs.clone()), ("changeOf", change_of.clone())]);
        let mut annotations = Vec::new();
        // Expected variation needs no summary or annotation.
        for change in changes.iter_mut().filter(|change| !change.is_variation()) {
            if let Some(annotation) = classify_change(classify, scope, &stage, sides, change)? {
                annotations.push(annotation);
            }
        }
        Ok(annotations)
    }
}

/// Classifies one change: whether `where` selects it, its summary and its
/// annotation.
fn classify_change(
    classify: &Classify,
    scope: &Context,
    stage: &Vars,
    sides: &Sides,
    change: &mut Change,
) -> Result<Option<(String, Cel)>, Failure> {
    let mut stage_scope = scope.new_inner_scope();
    stage_scope.set_variable_resolver(stage);
    let mut child = stage_scope.new_inner_scope();
    bind_change(&mut child, change);
    let mut items_bound = false;
    let mut ensure_items = |child: &mut Context| {
        if !items_bound {
            items_bound = true;
            bind_items(child, sides, change);
        }
    };
    if let Some(when) = &classify.when {
        // Items are converted only for the changes `where` selects,
        // unless `where` reads them.
        if classify.where_reads_items {
            ensure_items(&mut child);
        }
        match run(&child, when)? {
            Cel::Bool(true) => {}
            Cel::Bool(false) => return Ok(None),
            _ => return Err(when.fail("rules-evaluation", "Expected a bool")),
        }
    }
    ensure_items(&mut child);
    bind(&mut child, &classify.variables)?;
    if let Some(summary) = &classify.summary {
        match run(&child, summary)? {
            Cel::Null => {}
            Cel::String(text) => change.summary = Some(text.as_ref().clone()),
            _ => {
                return Err(summary.fail("rules-evaluation", &format!("Expected a string or null summary for {}", change.id)));
            }
        }
    }
    if let Some(annotation) = &classify.annotation {
        let value = run(&child, annotation)?;
        if value != Cel::Null {
            return Ok(Some((change.id.clone(), value)));
        }
    }
    Ok(None)
}

/// Binds what every per-change expression reads first: `change` and
/// `origin`.
pub(super) fn bind_change(child: &mut Context, change: &Change) {
    child.add_variable_from_value("change", change.to_cel());
    child.add_variable_from_value("origin", change.origin.as_deref().map(value::string).unwrap_or(Cel::Null));
}

/// Binds a change's items: `item`, `beforeItem`, `afterItem`, `befores` and
/// `afters`.
pub(super) fn bind_items(child: &mut Context, sides: &Sides, change: &Change) {
    let items = |side: usize, ids: &[String]| -> Vec<Cel> {
        ids.iter()
            .map(|id| sides[side].item(change.collection, id).unwrap_or(Cel::Null))
            .collect()
    };
    let befores = items(0, &change.before);
    let afters = items(1, &change.after);
    let single = |items: &[Cel]| match items {
        [item] => item.clone(),
        _ => Cel::Null,
    };
    // The change's item: the after one, or the before one when it was removed.
    let item = match single(&afters) {
        Cel::Null => single(&befores),
        after => after,
    };
    for (name, value) in [
        ("item", item),
        ("beforeItem", single(&befores)),
        ("afterItem", single(&afters)),
        ("befores", list(befores)),
        ("afters", list(afters)),
    ] {
        child.add_variable_from_value(name, value);
    }
}
