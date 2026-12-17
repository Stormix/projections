use crate::model::{At, Row};
use anyhow::{Result, bail};
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap, hash_map::Entry};

/// Unknown row kinds survive replay, but deltas can't address them by key.
fn identity_fields(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "schemas" | "roles" => &["name"],
        "tables" | "enums" | "sequences" | "views" | "procedures" | "indexes" => &["schema", "name"],
        "columns" | "fks" | "pks" | "uniques" | "checks" | "policies" => &["schema", "table", "name"],
        "privileges" => &["schema", "table", "grantor", "grantee", "type"],
        _ => return None,
    })
}

fn identity_of(kind: &str, fields: &Map<String, Value>) -> Option<String> {
    let parts: Vec<&Value> = identity_fields(kind)?
        .iter()
        .map(|field| fields.get(*field).unwrap_or(&Value::Null))
        .collect();
    serde_json::to_string(&parts).ok()
}

/// Delta keys encode `<kind>\0<identity>`. Normalize the JSON array so whitespace can't affect lookup.
pub(super) fn parse_key(key: &str) -> Option<(String, String)> {
    let (kind, identity) = key.split_once('\0')?;
    let identity: Vec<String> = serde_json::from_str(identity).ok()?;
    if kind.is_empty() || identity.is_empty() || identity_fields(kind).is_some_and(|fields| fields.len() != identity.len()) {
        return None;
    }
    Some((kind.to_owned(), serde_json::to_string(&identity).ok()?))
}

// Each pair maps a field on the target to a field on the referring row.
// A table rename updates `table` on its columns and `tableTo` on incoming foreign keys.
struct Edge {
    from: &'static str,
    to: &'static str,
    scalars: &'static [(&'static str, &'static str)],
    list: Option<ListEdge>,
    when_typed: bool,
}

struct ListEdge {
    list: &'static str,
    // Index entries store both column names and SQL expressions in `value`. Only rename columns.
    pick: Option<&'static str>,
    skip_when: Option<&'static str>,
}

const ON_SCHEMA: &[(&str, &str)] = &[("name", "schema")];
const ON_TABLE: &[(&str, &str)] = &[("schema", "schema"), ("name", "table")];
const ON_COLUMNS: &[(&str, &str)] = &[("schema", "schema"), ("table", "table")];

const fn edge(from: &'static str, to: &'static str, scalars: &'static [(&'static str, &'static str)]) -> Edge {
    Edge {
        from,
        to,
        scalars,
        list: None,
        when_typed: false,
    }
}

const fn columns_edge(from: &'static str, scalars: &'static [(&'static str, &'static str)], list: &'static str) -> Edge {
    Edge {
        from,
        to: "columns",
        scalars,
        list: Some(ListEdge {
            list,
            pick: None,
            skip_when: None,
        }),
        when_typed: false,
    }
}

const EDGES: &[Edge] = &[
    edge("tables", "schemas", ON_SCHEMA),
    edge("enums", "schemas", ON_SCHEMA),
    edge("sequences", "schemas", ON_SCHEMA),
    edge("views", "schemas", ON_SCHEMA),
    edge("checks", "tables", ON_TABLE),
    edge("columns", "tables", ON_TABLE),
    Edge {
        from: "columns",
        to: "enums",
        scalars: &[("schema", "typeSchema"), ("name", "type")],
        list: None,
        when_typed: true,
    },
    edge("indexes", "tables", ON_TABLE),
    Edge {
        from: "indexes",
        to: "columns",
        scalars: ON_COLUMNS,
        list: Some(ListEdge {
            list: "columns",
            pick: Some("value"),
            skip_when: Some("isExpression"),
        }),
        when_typed: false,
    },
    edge("pks", "tables", ON_TABLE),
    columns_edge("pks", ON_COLUMNS, "columns"),
    edge("uniques", "tables", ON_TABLE),
    columns_edge("uniques", ON_COLUMNS, "columns"),
    edge("fks", "tables", ON_TABLE),
    columns_edge("fks", ON_COLUMNS, "columns"),
    edge("fks", "tables", &[("schema", "schemaTo"), ("name", "tableTo")]),
    columns_edge("fks", &[("schema", "schemaTo"), ("table", "tableTo")], "columnsTo"),
];

impl Edge {
    fn applies(&self, row: &Row) -> bool {
        !self.when_typed
            || row
                .fields
                .get("typeSchema")
                .and_then(Value::as_str)
                .is_some_and(|schema| schema != "pg_catalog")
    }

    fn resolve(&self, row: &Row) -> Vec<String> {
        if !self.applies(row) {
            return vec![];
        }
        let mut target = Map::new();
        for (target_field, source) in self.scalars {
            target.insert((*target_field).into(), row.fields.get(*source).cloned().unwrap_or(Value::Null));
        }
        let Some(list) = &self.list else {
            return identity_of(self.to, &target).into_iter().collect();
        };
        let Some(elements) = row.fields.get(list.list).and_then(Value::as_array) else {
            return vec![];
        };
        elements
            .iter()
            .filter(|element| list.skip_when.is_none_or(|flag| element[flag] != true))
            .filter_map(|element| {
                let name = list.pick.map_or(element, |pick| &element[pick]).as_str()?;
                target.insert("name".into(), Value::from(name));
                identity_of(self.to, &target)
            })
            .collect()
    }

    fn relocate(&self, row: &Row, from: &Map<String, Value>, to: &Map<String, Value>) -> Option<Map<String, Value>> {
        if !self.applies(row) {
            return None;
        }
        let field = |fields: &Map<String, Value>, name: &str| fields.get(name).cloned().unwrap_or(Value::Null);
        if self
            .scalars
            .iter()
            .any(|(target, source)| field(&row.fields, source) != field(from, target))
        {
            return None;
        }
        let mut patch: Map<String, Value> = self
            .scalars
            .iter()
            .map(|(target, source)| ((*source).into(), field(to, target)))
            .collect();
        let Some(list) = &self.list else {
            return Some(patch);
        };
        let elements = row.fields.get(list.list)?.as_array()?;
        let mut changed = false;
        let moved: Vec<Value> = elements
            .iter()
            .map(|element| {
                if list.skip_when.is_some_and(|flag| element[flag] == true) {
                    return element.clone();
                }
                let named = list.pick.map_or(element, |pick| &element[pick]);
                if *named != field(from, "name") {
                    return element.clone();
                }
                changed = true;
                match list.pick {
                    Some(pick) => {
                        let mut element = element.clone();
                        element[pick] = field(to, "name");
                        element
                    }
                    None => field(to, "name"),
                }
            })
            .collect();
        if !changed {
            return None;
        }
        patch.insert(list.list.into(), Value::Array(moved));
        Some(patch)
    }
}

#[derive(Default)]
pub(super) struct Store {
    rows: Vec<Option<Row>>,
    keys: HashMap<(String, String), usize>,
    pub(super) diagnostics: Vec<String>,
}

impl Store {
    fn rekey(&mut self) -> Result<()> {
        self.keys.clear();
        for (index, row) in self.rows.iter().enumerate() {
            let Some(row) = row else { continue };
            let Some(identity) = identity_of(&row.kind, &row.fields) else {
                continue;
            };
            match self.keys.entry((row.kind.clone(), identity)) {
                Entry::Vacant(entry) => {
                    entry.insert(index);
                }
                Entry::Occupied(entry) => bail!("a migration moves {} {} onto another of that name", row.kind, entry.key().1),
            }
        }
        Ok(())
    }

    pub(super) fn push(&mut self, row: Row) {
        if let Some(identity) = identity_of(&row.kind, &row.fields) {
            self.keys.insert((row.kind.clone(), identity), self.rows.len());
        }
        self.rows.push(Some(row));
    }

    // Two branches can independently create the same object.
    pub(super) fn create(&mut self, row: Row) -> Result<()> {
        if let Some(identity) = identity_of(&row.kind, &row.fields)
            && let Some((key, &index)) = self.keys.get_key_value(&(row.kind.clone(), identity))
        {
            let stored = self.rows[index].as_ref().expect("indexed row");
            let same = stored
                .fields
                .iter()
                .all(|(field, value)| row.fields.get(field).unwrap_or(&Value::Null) == value);
            if !same {
                bail!("two migrations create {} {} with different fields", row.kind, key.1);
            }
            return Ok(());
        }
        self.push(row);
        Ok(())
    }

    pub(super) fn drop(&mut self, key: &(String, String)) -> bool {
        let Some(index) = self.keys.remove(key) else { return false };
        self.rows[index] = None;
        true
    }

    pub(super) fn alter(&mut self, key: &(String, String), set: &Map<String, Value>, at: At) -> Result<bool> {
        let Some(&index) = self.keys.get(key) else {
            return Ok(false);
        };
        let row = self.rows[index].as_mut().expect("indexed row");
        let before = row.fields.clone();
        for (field, value) in set {
            row.fields.insert(field.clone(), value.clone());
        }
        row.at = at;
        if identity_of(&row.kind, &row.fields).as_ref() == Some(&key.1) {
            return Ok(true);
        }
        let mut queue = vec![(key.clone(), before, row.fields.clone())];
        // Resolve references before propagating a rename. A table rename also changes each column's identity.
        let mut named: HashMap<(String, String), Vec<(usize, &Edge)>> = HashMap::new();
        for (index, row) in self.rows.iter().enumerate() {
            let Some(row) = row else { continue };
            for edge in EDGES.iter().filter(|edge| edge.from == row.kind) {
                for identity in edge.resolve(row) {
                    named.entry((edge.to.to_owned(), identity)).or_default().push((index, edge));
                }
            }
        }
        let mut visited = BTreeSet::from([key.clone()]);
        while let Some((moved, from, to)) = queue.pop() {
            for &(dependent, edge) in named.get(&moved).into_iter().flatten() {
                let Some(row) = self.rows[dependent].as_mut() else { continue };
                let Some(patch) = edge.relocate(row, &from, &to) else { continue };
                let old = row.fields.clone();
                let old_identity = identity_of(&row.kind, &old);
                row.fields.extend(patch);
                let new_identity = identity_of(&row.kind, &row.fields);
                if let Some(old_identity) = old_identity
                    && new_identity.as_ref() != Some(&old_identity)
                {
                    let moved = (row.kind.clone(), old_identity);
                    if visited.insert(moved.clone()) {
                        queue.push((moved, old, row.fields.clone()));
                    }
                }
            }
        }
        self.rekey()?;
        Ok(true)
    }

    pub(super) fn into_rows(self) -> Vec<Row> {
        self.rows.into_iter().flatten().collect()
    }
}
