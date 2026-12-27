//! An OpenAPI 3.x or Swagger 2.0 document, read as JSON, and its local `$ref`s.

use anyhow::Result;
use projections_extractor_sdk::{Diagnostic, KeyLines, fail};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

/// `$ref`s followed one after another at most, so a cycle of references ends.
const MAX_HOPS: usize = 16;

/// Which specification a document follows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Specification {
    /// Swagger 2.0: `definitions`, `securityDefinitions`, `in: body` parameters.
    Swagger2,
    /// OpenAPI 3.x: `components`, `requestBody`, `content` by media type.
    OpenApi3,
}

/// A collection of named components an operation refers to by `$ref`, each
/// declaration of its own: `#/components/responses/NotFound`, or Swagger's
/// `#/responses/NotFound`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shared {
    Parameter,
    RequestBody,
    Response,
}

impl Shared {
    pub const ALL: [Self; 3] = [Self::Parameter, Self::RequestBody, Self::Response];

    /// Where the collection is: OpenAPI 3.x's under `components`, Swagger 2.0's at the top level (it has no shared request bodies).
    pub fn pointer(self, specification: Specification) -> Option<&'static str> {
        match (self, specification) {
            (Self::Parameter, Specification::OpenApi3) => Some("/components/parameters"),
            (Self::RequestBody, Specification::OpenApi3) => Some("/components/requestBodies"),
            (Self::Response, Specification::OpenApi3) => Some("/components/responses"),
            (Self::Parameter, Specification::Swagger2) => Some("/parameters"),
            (Self::RequestBody, Specification::Swagger2) => None,
            (Self::Response, Specification::Swagger2) => Some("/responses"),
        }
    }

    /// The entity kind and ID prefix: `parameter`, `request-body`, `response`.
    pub fn kind(self) -> &'static str {
        match self {
            Self::Parameter => "parameter",
            Self::RequestBody => "request-body",
            Self::Response => "response",
        }
    }
}

/// A parsed document, the `x-` extensions to keep, and what reading it noticed:
/// references it couldn't follow, and the details (`format`, `pattern`) of the
/// types being written.
pub struct Document<'a> {
    pub root: &'a Value,
    pub specification: Specification,
    /// The declared version: `3.0.3`, `3.1.0` or `2.0`.
    pub version: String,
    /// `x-` names to keep as attributes, each exact or a prefix ending in `*` (`inputs.extensions`).
    extensions: Vec<String>,
    /// Where the document's text writes each key, for evidence's lines.
    lines: KeyLines,
    notes: RefCell<BTreeSet<String>>,
    details: RefCell<Details>,
}

/// The details of the types written since they were last taken, by where they
/// apply: `format` and `pattern` read apart from the type, as quieter attributes.
#[derive(Default)]
struct Details {
    /// Where the type being written is, from the declaration: `limit`, `body.id`.
    path: Vec<String>,
    found: BTreeMap<String, BTreeSet<String>>,
}

impl<'a> Document<'a> {
    /// The document at `path`, failing when it isn't OpenAPI 3.x or Swagger 2.0.
    pub fn new(root: &'a Value, path: &str) -> Result<Self> {
        let not_openapi = |why: &str| {
            fail(
                "The document isn't an OpenAPI or Swagger document: set inputs.document to one",
                Some(Diagnostic::new(format!("Not an OpenAPI or Swagger document: {why}")).at(path, None)),
            )
        };
        if !root.is_object() {
            return Err(not_openapi("its top level isn't an object"));
        }
        let (specification, version) = match (root.get("openapi"), root.get("swagger")) {
            (Some(version), _) => (Specification::OpenApi3, version_text(version)),
            (None, Some(version)) => (Specification::Swagger2, version_text(version)),
            (None, None) => return Err(not_openapi("it has no top-level `openapi` or `swagger` version")),
        };
        let supported = match specification {
            Specification::OpenApi3 => version.starts_with("3."),
            Specification::Swagger2 => version == "2.0" || version == "2",
        };
        if !supported {
            return Err(fail(
                "The document's specification version isn't one this extractor reads: it reads OpenAPI 3.x and Swagger 2.0",
                Some(
                    Diagnostic::new(format!(
                        "Declares version {version}; openapi-spec reads OpenAPI 3.x and Swagger 2.0"
                    ))
                    .at(path, None),
                ),
            ));
        }
        Ok(Self {
            root,
            specification,
            version,
            extensions: vec![],
            lines: KeyLines::default(),
            notes: RefCell::default(),
            details: RefCell::default(),
        })
    }

    /// The document whose text writes its keys at `lines`.
    pub fn with_lines(mut self, lines: KeyLines) -> Self {
        self.lines = lines;
        self
    }

    /// Where a declaration comes from: the document, at the line of the nearest key on `pointer`, the JSON pointer
    /// of what declares it (`/paths/~1pets/get`), when the text writes one. A declaration the document brings in
    /// from elsewhere (the operations of a path item a `$ref` names) is at the key that holds it.
    pub fn evidence(&self, source: &str, pointer: &str) -> Value {
        let mut evidence = json!({"kind": "openapi", "source": source});
        if let Some(line) = self.lines.nearest(pointer) {
            evidence["location"] = json!({"line": line});
        }
        json!([evidence])
    }

    /// The document keeping the `x-` extensions `patterns` names (exact names, or prefixes ending in `*`) as attributes.
    pub fn with_extensions(mut self, patterns: Vec<String>) -> Self {
        self.extensions = patterns;
        self
    }

    /// Keeps the `x-` extensions `patterns` names as attributes too, of the declarations read from now on.
    pub fn keep_extensions(&mut self, patterns: impl IntoIterator<Item = String>) {
        self.extensions.extend(patterns);
    }

    /// The extensions of `object` its patterns keep, by name, each value as text: a string as itself, anything else as
    /// JSON. A string that would read as JSON (`"true"`, `"10"`, `"\"a\""`) is written as JSON too, quoted, so a value
    /// whose type changes always reads differently.
    pub fn extensions(&self, object: &Value) -> Vec<(String, String)> {
        let kept = |name: &str| {
            self.extensions.iter().any(|pattern| match pattern.strip_suffix('*') {
                Some(prefix) => name.starts_with(prefix),
                None => name == pattern,
            })
        };
        object
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(name, _)| name.starts_with("x-") && kept(name))
            .map(|(name, value)| {
                let reads_as_json = |text: &str| serde_json::from_str::<Value>(text).is_ok();
                // A string goes into the extraction's data as read, so one that starts with the integer mark keeps the
                // second mark `numbers::parse` gave it, which the extraction's writer takes off.
                let text = match projections_extractor_sdk::numbers::string(value) {
                    Some(text) if !reads_as_json(text) => value.as_str().unwrap_or(text).to_owned(),
                    _ => projections_extractor_sdk::numbers::text(value),
                };
                (name.clone(), text)
            })
            .collect()
    }

    /// `write`, with the details of the types it writes read as being under `segment` (a parameter, a member).
    pub fn within<T>(&self, segment: &str, write: impl FnOnce() -> T) -> T {
        self.details.borrow_mut().path.push(segment.to_owned());
        let result = write();
        self.details.borrow_mut().path.pop();
        result
    }

    /// Records a detail of the type being written: `format` `uuid`, under the current path.
    pub fn detail(&self, key: &str, value: String) {
        let mut details = self.details.borrow_mut();
        let name = match details.path.join(".") {
            path if path.is_empty() => key.to_owned(),
            path => format!("{path} {key}"),
        };
        details.found.entry(name).or_default().insert(value);
    }

    /// The details recorded since they were last taken, by name, alternatives joined with ` | `.
    pub fn take_details(&self) -> Vec<(String, String)> {
        std::mem::take(&mut self.details.borrow_mut().found)
            .into_iter()
            .map(|(name, values)| (name, values.into_iter().collect::<Vec<_>>().join(" | ")))
            .collect()
    }

    /// Records something the extraction leaves out, reported once as a diagnostic.
    pub fn note(&self, text: String) {
        self.notes.borrow_mut().insert(text);
    }

    /// Everything noted, in order.
    pub fn notes(&self) -> Vec<String> {
        self.notes.borrow().iter().cloned().collect()
    }

    /// The value a local `$ref` (`#/components/schemas/Pet`) points at, if any.
    pub fn pointer(&self, reference: &str) -> Option<&'a Value> {
        let fragment = reference.strip_prefix('#')?;
        self.root.pointer(&percent_decoded(fragment))
    }

    /// `value`, or what its local `$ref`s lead to: a shared parameter, response,
    /// request body or path item. `None` when a reference leads nowhere.
    pub fn resolve(&self, value: &'a Value) -> Option<&'a Value> {
        let mut current = value;
        for _ in 0..MAX_HOPS {
            let Some(reference) = current.get("$ref").and_then(Value::as_str) else {
                return Some(current);
            };
            match self.pointer(reference) {
                Some(target) => current = target,
                None => {
                    self.unresolved(reference);
                    return None;
                }
            }
        }
        self.note(format!("$ref chain through {} is a cycle; it isn't followed", reference_of(value)));
        None
    }

    fn unresolved(&self, reference: &str) {
        if reference.starts_with('#') {
            self.note(format!("$ref {reference} points at nothing in the document"));
        } else {
            self.note(format!("$ref {reference} names another file, which isn't read"));
        }
    }

    /// How a schema `$ref` reads in a type: the schema's name, `Pet`, for a
    /// component or definition; otherwise the pointer as written.
    pub fn schema_name(&self, reference: &str) -> String {
        let (file, fragment) = reference.split_once('#').unwrap_or((reference, ""));
        if !file.is_empty() {
            self.unresolved(reference);
            let last = fragment.rsplit('/').next().filter(|segment| !segment.is_empty());
            return last.map_or_else(|| file.rsplit('/').next().unwrap_or(file).to_owned(), token);
        }
        if self.pointer(reference).is_none() {
            self.unresolved(reference);
        }
        for prefix in ["/components/schemas/", "/definitions/"] {
            if let Some(name) = fragment.strip_prefix(prefix).filter(|name| !name.contains('/')) {
                return token(name);
            }
        }
        reference.to_owned()
    }

    /// The name of the shared parameter, request body or response `value`
    /// refers to (`#/components/responses/NotFound` is `NotFound`), which an
    /// operation reads as that name, as it does a schema's; `None` for a value
    /// declared in place or referring elsewhere. Another file's component is
    /// named too, and noted, as it isn't read.
    pub fn shared_name(&self, value: &Value, shared: Shared) -> Option<String> {
        let reference = value.get("$ref").and_then(Value::as_str)?;
        let (file, fragment) = reference.split_once('#').unwrap_or((reference, ""));
        let collections: &[&str] = match shared {
            Shared::Parameter => &["/components/parameters/", "/parameters/"],
            Shared::RequestBody => &["/components/requestBodies/"],
            Shared::Response => &["/components/responses/", "/responses/"],
        };
        let name = collections
            .iter()
            .find_map(|prefix| fragment.strip_prefix(prefix).filter(|name| !name.is_empty() && !name.contains('/')))?;
        if !file.is_empty() || self.pointer(reference).is_none() {
            self.unresolved(reference);
        }
        Some(token(name))
    }
}

fn reference_of(value: &Value) -> &str {
    value.get("$ref").and_then(Value::as_str).unwrap_or_default()
}

/// A version as written: `3.0.3`, or YAML's unquoted `2.0`, a number.
fn version_text(version: &Value) -> String {
    match version {
        Value::String(text) => text.trim().to_owned(),
        Value::Number(number) => {
            let text = number.to_string();
            if text.contains('.') { text } else { format!("{text}.0") }
        }
        other => other.to_string(),
    }
}

/// One JSON pointer token, unescaped: `~1` is `/`, `~0` is `~`.
fn token(segment: &str) -> String {
    percent_decoded(segment).replace("~1", "/").replace("~0", "~")
}

/// A URI fragment with its `%XX` escapes decoded, as `$ref`s may encode a pointer.
fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let escape = (bytes[index] == b'%')
            .then(|| text.get(index + 1..index + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match escape {
            Some(byte) => {
                decoded.push(byte);
                index += 3;
            }
            None => {
                decoded.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8(decoded).unwrap_or_else(|_| text.to_owned())
}
