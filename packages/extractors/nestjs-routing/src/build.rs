//! The `api/v0` extraction's entities: one `route` per route a handler serves, and one `unresolved` per declaration
//! that couldn't be read.

use crate::constants::MAX_LABEL_CHARS;
use crate::controllers::{Enhancers, Redirect, Status};
use crate::routes::{Route, Unresolved};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// An item's ID: its kind, its application's directory when IDs need it, then its key.
fn id(kind: &str, application: Option<&str>, key: &str) -> String {
    match application {
        Some(application) if !application.is_empty() => format!("{kind}:{application}:{key}"),
        _ => format!("{kind}:{key}"),
    }
}

fn status(status: &Status) -> Value {
    match status {
        Status::Code(code) => json!(code),
        Status::Written(text) => json!(text),
    }
}

/// A status code as a signature says it: the number, or the argument as written.
fn status_text(status: &Status) -> String {
    match status {
        Status::Code(code) => code.to_string(),
        Status::Written(text) => text.clone(),
    }
}

fn redirect(redirect: &Redirect) -> Value {
    json!({"url": redirect.url, "status": redirect.status.as_ref().map(status)})
}

/// Whether the route's versions are said beside its path rather than in it.
fn versions_beside(route: &Route) -> bool {
    !route.versions.is_empty() && route.versioning.as_deref() != Some("URI")
}

/// What `enhancers` binds, as a signature says it: ` guards [JwtAuthGuard] pipes [ValidationPipe]`.
fn enhanced(enhancers: &Enhancers) -> String {
    let lists = [
        ("guards", &enhancers.guards),
        ("interceptors", &enhancers.interceptors),
        ("pipes", &enhancers.pipes),
        ("filters", &enhancers.filters),
    ];
    lists
        .iter()
        .filter(|(_, items)| !items.is_empty())
        .map(|(label, items)| format!(" {label} [{}]", items.join(", ")))
        .collect()
}

/// What an unresolved declaration is and why, as one line: a handler's says what is known of its route too,
/// `the controller's path is computed: Paths.Admin; GET /${Paths.Admin}/:id guards [JwtAuthGuard]`.
fn unresolved_signature(item: &Unresolved) -> String {
    let mut signature = format!("{}: {}", item.reason, item.text);
    if let (Some(method), false) = (&item.method, item.paths.is_empty()) {
        signature.push_str(&format!("; {method} {}{}", item.paths.join(", "), enhanced(&item.enhancers)));
    }
    signature
}

/// What a route reaches and what it goes through, as one line: `OrdersController.findOne guards [JwtAuthGuard]`.
pub fn signature(route: &Route) -> String {
    let handler = &route.handler;
    let mut signature = format!("{}.{}", route.controller, handler.name);
    let mut add = |label: &str, items: &[String]| {
        if !items.is_empty() {
            signature.push_str(&format!(" {label} [{}]", items.join(", ")));
        }
    };
    if versions_beside(route) {
        add("version", &route.versions);
    }
    add("host", &route.hosts);
    signature.push_str(&enhanced(&route.enhancers));
    if let Some(code) = &handler.status {
        signature.push_str(&format!(" status {}", status_text(code)));
    }
    if let Some(Redirect { url, status: code }) = &handler.redirect {
        signature.push_str(&format!(" redirect {url}"));
        if let Some(code) = code {
            signature.push_str(&format!(" {}", status_text(code)));
        }
    }
    for header in &handler.headers {
        signature.push_str(&format!(" header {header}"));
    }
    if let Some(template) = &handler.render {
        signature.push_str(&format!(" render {template}"));
    }
    if handler.decorator == "Sse" {
        signature.push_str(" sse");
    }
    signature
}

fn evidence(file: &str, line: usize) -> Value {
    json!([{"kind": "nestjs-routes", "source": file, "location": {"line": line}}])
}

/// `text`'s first line, cut to [`MAX_LABEL_CHARS`].
fn label(text: &str) -> String {
    let first = text.lines().next().unwrap_or_default().trim();
    if first.chars().count() > MAX_LABEL_CHARS {
        first.chars().take(MAX_LABEL_CHARS - 1).chain(['…']).collect()
    } else {
        first.to_owned()
    }
}

/// The entities of `routes` and `unresolved`, sorted by ID; IDs name each route's application when `applications`
/// says there are several. A second route at the same key gets `#2`.
pub fn entities(routes: &[Route], unresolved: &[Unresolved], applications: usize) -> Vec<Value> {
    let named = |application: &str| (applications > 1).then(|| application.to_owned());
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut unique = |identity: String| {
        let count = seen.entry(identity.clone()).or_default();
        *count += 1;
        if *count == 1 { identity } else { format!("{identity} #{count}") }
    };
    let mut entities = Vec::new();
    for route in routes {
        let handler = &route.handler;
        let mut key = format!("{} {}", route.path, route.method);
        if versions_beside(route) {
            key.push_str(&format!(" version {}", route.versions.join(",")));
        }
        entities.push(json!({
            "id": unique(id("route", named(&route.application).as_deref(), &key)),
            "kind": "route", "label": format!("{} {}", route.method, route.path), "confidence": "authoritative",
            "data": {
                "signature": signature(route), "verbs": [route.method], "path": route.path, "params": route.params(),
                "versions": route.versions, "versioning": route.versioning, "controller": route.controller,
                "handler": handler.name, "decorator": handler.decorator, "hosts": route.hosts,
                "guards": route.enhancers.guards, "interceptors": route.enhancers.interceptors,
                "pipes": route.enhancers.pipes, "filters": route.enhancers.filters,
                "decorators": route.enhancers.decorators, "status": handler.status.as_ref().map(status),
                "redirect": handler.redirect.as_ref().map(redirect), "headers": handler.headers,
                "render": handler.render, "parameters": handler.parameters, "returns": handler.returns,
                "inheritedFrom": handler.inherited.as_ref().map(|(class, _)| class), "application": route.application,
            },
            "evidence": evidence(handler.inherited.as_ref().map_or(&route.file, |(_, file)| file), handler.line),
        }));
    }
    for item in unresolved {
        let (key, text_label) = match (&item.controller, &item.handler) {
            (Some(controller), Some(handler)) => (format!("{}:{controller}.{handler}", item.file), format!("{controller}.{handler}")),
            _ => (format!("{}:{}", item.file, label(&item.text)), label(&item.text)),
        };
        let mut data = json!({
            "signature": unresolved_signature(item), "text": item.text, "reason": item.reason,
            "controller": item.controller, "handler": item.handler, "verbs": item.method.iter().collect::<Vec<_>>(),
            "application": item.application,
        });
        if !item.paths.is_empty() {
            let enhancers = &item.enhancers;
            data["paths"] = json!(item.paths);
            data["guards"] = json!(enhancers.guards);
            data["interceptors"] = json!(enhancers.interceptors);
            data["pipes"] = json!(enhancers.pipes);
            data["filters"] = json!(enhancers.filters);
            data["decorators"] = json!(enhancers.decorators);
        }
        entities.push(json!({
            "id": unique(id("unresolved", named(&item.application).as_deref(), &key)),
            "kind": "unresolved", "label": text_label, "confidence": "authoritative",
            "data": data,
            "evidence": evidence(&item.file, item.line),
        }));
    }
    entities.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    entities
}
