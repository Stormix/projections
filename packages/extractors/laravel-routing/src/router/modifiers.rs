//! The modifiers chained after a route. A modifier whose value can't be read (a constraint, middleware, a name, a
//! domain, a prefix, an ability or a default) is kept on the route, as written, rather than listed apart from it: the
//! route is still there, at the path it declares.

use super::*;

/// A modifier as written, every argument in full with its name or spread: `where('song', config('routes.song'))`.
fn written(env: &Env, link: &Link) -> String {
    let args: Vec<String> = link
        .args
        .iter()
        .map(|arg| {
            let value = collapsed(env.source.get(arg.value.span.clone()).unwrap_or_default());
            match (&arg.name, arg.spread) {
                (Some(name), _) => format!("{name}: {value}"),
                (None, true) => format!("...{value}"),
                (None, false) => value,
            }
        })
        .collect();
    format!("{}({})", link.name, args.join(", "))
}

/// PHP source with each run of whitespace outside a quoted string made one space, so reformatting doesn't change it
/// and two strings that differ only in their spaces stay apart.
fn collapsed(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut space = false;
    for character in source.trim().chars() {
        if let Some(open) = quote {
            out.push(character);
            if escaped {
                escaped = false;
            } else if character == '\\' {
                escaped = true;
            } else if character == open {
                quote = None;
            }
            continue;
        }
        if character.is_whitespace() {
            space = true;
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        if matches!(character, '\'' | '"') {
            quote = Some(character);
        }
        out.push(character);
    }
    out
}

impl Router<'_> {
    /// The modifiers chained after a route: `->name()`, `->middleware()`, `->where()`, ...
    pub(super) fn modify_route(&mut self, env: &Env, route: &mut Route, links: &[Link], group: &Group) {
        for link in links {
            let method = link.name.to_ascii_lowercase();
            let first = link.args.first().map(|a| &a.value);
            let second = link.args.get(1).map(|a| &a.value);
            let pattern = match method.as_str() {
                "wherenumber" => Some("[0-9]+".to_owned()),
                "wherealpha" => Some("[a-zA-Z]+".to_owned()),
                "wherealphanumeric" => Some("[a-zA-Z0-9]+".to_owned()),
                "whereuuid" => Some(UUID_PATTERN.to_owned()),
                "whereulid" => Some(ULID_PATTERN.to_owned()),
                "wherein" => second
                    .and_then(|values| self.literal(env, values))
                    .and_then(|values| values.strings())
                    .map(|values| values.join("|")),
                _ => None,
            };
            if method.starts_with("where") && method != "where" {
                match (self.parameters(env, first), pattern) {
                    (Some(parameters), Some(pattern)) => {
                        for parameter in parameters {
                            route.wheres.insert(parameter, pattern.clone());
                        }
                    }
                    _ => route.computed.push(written(env, link)),
                }
                continue;
            }
            match method.as_str() {
                "name" | "as" => match self.string(env, first) {
                    Some(name) => route.add_name(&name),
                    None => route.computed.push(written(env, link)),
                },
                "middleware" => match self.strings(env, link) {
                    Some(middleware) => route.middleware.extend(middleware),
                    None => route.computed.push(written(env, link)),
                },
                "withoutmiddleware" => match self.strings(env, link) {
                    Some(middleware) => route.without_middleware.extend(middleware),
                    None => route.computed.push(written(env, link)),
                },
                "where" => match first.and_then(|f| self.literal(env, f)) {
                    Some(Literal::Array(items)) => {
                        for (key, value) in items {
                            if let (Some(key), Some(value)) = (key.and_then(|k| k.to_text()), value.to_text()) {
                                route.wheres.insert(key, value);
                            }
                        }
                    }
                    Some(name) => match (name.to_text(), self.string(env, second)) {
                        (Some(name), Some(pattern)) => {
                            route.wheres.insert(name, pattern);
                        }
                        _ => route.computed.push(written(env, link)),
                    },
                    None => route.computed.push(written(env, link)),
                },
                "domain" => match self.string(env, first) {
                    Some(domain) => route.domain = Some(domain),
                    None => {
                        route.computed.push(written(env, link));
                        route.unplaced = true;
                    }
                },
                "prefix" => match self.string(env, first) {
                    Some(prefix) => route.path = format!("/{}", join_paths(&prefix, &route.path)),
                    None => {
                        route.computed.push(written(env, link));
                        route.unplaced = true;
                    }
                },
                // `->can('update', 'post')` is the `can:update,post` middleware.
                "can" => {
                    let ability = self.string(env, first);
                    let models = match second {
                        Some(models) => self.literal(env, models).and_then(|m| m.strings()),
                        None => Some(Vec::new()),
                    };
                    match (ability, models) {
                        (Some(ability), Some(models)) => {
                            let mut parts = vec![ability];
                            parts.extend(models);
                            route.middleware.push(format!("can:{}", parts.join(",")));
                        }
                        _ => route.computed.push(written(env, link)),
                    }
                }
                "defaults" => {
                    let value = second.and_then(|v| self.literal(env, v)).map(|v| v.display());
                    match (self.string(env, first), value) {
                        (Some(key), Some(value)) => route.options.push(format!("defaults({key}, {value})")),
                        _ => route.computed.push(written(env, link)),
                    }
                }
                "scopebindings" | "withoutscopedbindings" | "withtrashed" | "block" | "fallback" | "missing" | "lock" => {
                    let option = match method.as_str() {
                        "scopebindings" => "scopeBindings",
                        "withoutscopedbindings" => "withoutScopedBindings",
                        "withtrashed" => "withTrashed",
                        other => other,
                    };
                    if !route.options.iter().any(|o| o == option) {
                        route.options.push(option.to_owned());
                    }
                }
                _ => self.unresolved(env, link.expr, "a route modifier Projections doesn't apply", group),
            }
        }
    }
}
