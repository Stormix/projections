//! The applications a repository bootstraps and what configures their routes: each file that calls
//! `NestFactory.create` is an application's bootstrap file, and the `setGlobalPrefix` and `enableVersioning` calls in
//! its directory give every route of its controllers its global prefix and versioning, except the calls
//! [`not_on_an_application`] proves configure none.

use crate::constants::CONFIGURES;
use crate::controllers::{Nest, Versions};
use crate::scan::{Call, Scanned};
use crate::syntax::Expr;

/// A global prefix: the prefix, the routes it leaves out and the exclusions that couldn't be read, as written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GlobalPrefix {
    pub prefix: String,
    pub exclude: Vec<Exclusion>,
    pub unread: Vec<String>,
}

/// A route the global prefix leaves out: its path, and its request method unless it is every method.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Exclusion {
    pub path: String,
    pub method: Option<String>,
}

/// How an application versions its routes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Versioning {
    /// `URI`, `HEADER`, `MEDIA_TYPE` or `CUSTOM`, as `VersioningType` names them.
    pub kind: String,
    /// A URI version's prefix: `v` unless `prefix` sets another, empty for `prefix: false`.
    pub prefix: String,
    /// The `defaultVersion` a controller without a version of its own has.
    pub default: Option<Versions>,
    /// The header (`HEADER`) or media type key (`MEDIA_TYPE`) that carries a request's version.
    pub carrier: Option<String>,
}

impl Versioning {
    /// Whether a route's version is a segment of its path.
    pub fn in_path(&self) -> bool {
        self.kind == "URI"
    }
}

/// Why some configuration can't be told, and what in the source says so, as written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unread {
    pub reason: String,
    pub text: String,
}

/// A setting of an application: absent (NestJS's default), read, or set by something the source doesn't show, which a
/// route depending on it can't be told without.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Setting<T> {
    Absent,
    Known(T),
    Unknown(Unread),
}

impl<T> Setting<T> {
    /// The setting, when it is read.
    pub fn known(&self) -> Option<&T> {
        match self {
            Setting::Known(value) => Some(value),
            _ => None,
        }
    }

    /// Why it can't be told, when it can't.
    pub fn unknown(&self) -> Option<&Unread> {
        match self {
            Setting::Unknown(unread) => Some(unread),
            _ => None,
        }
    }
}

/// An application: its directory, its bootstrap files, the global prefix and versioning they set, and whether the
/// paths `RouterModule` gives its modules can all be told.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Application {
    /// Its directory: its bootstrap file's `src` folder's parent, else the file's own (empty at the project's root).
    pub root: String,
    /// The files that call `NestFactory.create` in it; none for the one application of a project without any.
    pub bootstraps: Vec<String>,
    pub prefix: Setting<GlobalPrefix>,
    pub versioning: Setting<Versioning>,
    /// Why the paths `RouterModule.register` gives its modules can't all be told, when they can't.
    pub modules: Option<Unread>,
}

impl Application {
    pub fn new(root: &str) -> Self {
        Application {
            root: root.to_owned(),
            bootstraps: Vec::new(),
            prefix: Setting::Absent,
            versioning: Setting::Absent,
            modules: None,
        }
    }

    /// Why its routes can't be told, when its global prefix, versioning or module paths can't.
    pub fn unknown(&self) -> Option<&Unread> {
        self.prefix.unknown().or(self.versioning.unknown()).or(self.modules.as_ref())
    }

    /// Whether `file` is in its directory.
    pub fn holds(&self, file: &str) -> bool {
        self.root.is_empty() || file.strip_prefix(&self.root).is_some_and(|rest| rest.starts_with('/'))
    }
}

/// The directory of the application whose bootstrap file is `file`: the parent of the last `src` directory on its path
/// (`server` for `server/src/workers/api.ts`), as a NestJS application keeps its sources in `src`; else the file's own.
pub fn root(file: &str) -> String {
    let directory = file.rsplit_once('/').map_or("", |(directory, _)| directory);
    let directories: Vec<&str> = directory.split('/').collect();
    match directories.iter().rposition(|directory| *directory == "src") {
        Some(at) => directories[..at].join("/"),
        None => directory.to_owned(),
    }
}

/// The index of the application `file` belongs to: the one with the deepest directory that holds it.
pub fn owner(applications: &[Application], file: &str) -> Option<usize> {
    applications
        .iter()
        .enumerate()
        .filter(|(_, application)| application.holds(file))
        .max_by_key(|(_, application)| application.root.len())
        .map(|(index, _)| index)
}

/// Whether `call` bootstraps an application: `create` on what `core`, its file's names for `@nestjs/core`'s exports,
/// says is `NestFactory`.
pub fn bootstraps(call: &Call, core: &Nest) -> bool {
    call.method() == "create" && core.export(call.receiver()) == Some("NestFactory")
}

/// Whether `call`, one of `file`'s, is a `setGlobalPrefix` or `enableVersioning` call proven to configure no
/// application: inside an implementation of the method it calls, on that implementation's own object (`this.…` or
/// `super`), forwarding it, as NestJS's own `setGlobalPrefix(prefix) { this.config.setGlobalPrefix(prefix) }` does. A
/// same-named helper's call on anything else (`function setGlobalPrefix(app) { app.setGlobalPrefix('api') }`) may be
/// on an application.
pub fn not_on_an_application(file: &Scanned, call: &Call) -> bool {
    let receiver = call.receiver();
    let own = ["this", "super"]
        .iter()
        .any(|object| receiver == *object || receiver.strip_prefix(object).is_some_and(|rest| rest.starts_with('.')));
    own && CONFIGURES.contains(&call.method())
        && file
            .functions
            .iter()
            .any(|function| function.name == call.method() && function.body.contains(&call.at))
}

/// The last name of a member written as `VersioningType.URI` or `RequestMethod.GET`.
fn member(text: &str) -> &str {
    text.rsplit('.').next().unwrap_or(text)
}

/// The global prefix a `setGlobalPrefix` call sets, or why it can't be read.
pub fn global_prefix(call: &Call) -> Result<GlobalPrefix, String> {
    let Some(Expr::Str(prefix)) = call.arguments.first() else {
        return Err("the global prefix is computed".to_owned());
    };
    let (exclude, unread) = exclusions(call);
    Ok(GlobalPrefix {
        prefix: prefix.clone(),
        exclude,
        unread,
    })
}

/// The routes a `setGlobalPrefix` call's options leave out, whatever its prefix (which `inputs.globalPrefix` may
/// supply), and those that can't be read, as written.
pub fn exclusions(call: &Call) -> (Vec<Exclusion>, Vec<String>) {
    let (mut exclude, mut unread) = (Vec::new(), Vec::new());
    let Some(options) = call.arguments.get(1) else {
        return (exclude, unread);
    };
    match options.property("exclude") {
        Ok(Some(Expr::Array(items))) => {
            for item in items {
                match exclusion(item) {
                    Some(exclusion) => exclude.push(exclusion),
                    None => unread.push(item.written()),
                }
            }
        }
        Ok(Some(other)) => unread.push(other.written()),
        Ok(None) => {}
        Err(text) => unread.push(text),
    }
    (exclude, unread)
}

/// An `exclude` entry: a path, or `{path, method: RequestMethod.X}`.
fn exclusion(item: &Expr) -> Option<Exclusion> {
    if let Expr::Str(path) = item {
        return Some(Exclusion {
            path: path.clone(),
            method: None,
        });
    }
    let path = item.property("path").ok()??.as_str()?.to_owned();
    let method = match item.property("method").ok()? {
        None => None,
        Some(Expr::Other(text)) if member(text) == "ALL" => None,
        Some(Expr::Other(text)) if text.contains("RequestMethod.") => Some(member(text).to_owned()),
        Some(_) => return None,
    };
    Some(Exclusion { path, method })
}

/// The versioning an `enableVersioning` call turns on (URI versioning without options), or why it can't be read.
pub fn versioning(call: &Call) -> Result<Versioning, String> {
    let Some(options) = call.arguments.first() else {
        return Ok(Versioning {
            kind: "URI".to_owned(),
            prefix: "v".to_owned(),
            default: None,
            carrier: None,
        });
    };
    let kind = match options.property("type") {
        Ok(Some(Expr::Other(text))) if ["URI", "HEADER", "MEDIA_TYPE", "CUSTOM"].contains(&member(text)) => member(text).to_owned(),
        _ => return Err("the versioning type is computed".to_owned()),
    };
    let prefix = match options.property("prefix") {
        Ok(None) => "v".to_owned(),
        Ok(Some(Expr::Bool(false))) => String::new(),
        Ok(Some(Expr::Str(prefix))) => prefix.clone(),
        _ => return Err("the version prefix is computed".to_owned()),
    };
    let default = match options.property("defaultVersion") {
        Ok(default) => default.map(Versions::of),
        Err(_) => return Err("the default version is computed".to_owned()),
    };
    let text = |carrier: &Expr| carrier.as_str().map_or_else(|| carrier.written(), str::to_owned);
    let carrier = match (options.property("header"), options.property("key")) {
        (Ok(Some(carrier)), _) | (_, Ok(Some(carrier))) => Some(text(carrier)),
        (Err(spread), _) | (_, Err(spread)) => Some(spread),
        _ => None,
    };
    Ok(Versioning {
        kind,
        prefix,
        default,
        carrier,
    })
}

/// Whether `path` (a route's path without its global prefix and version) matches an exclusion's, as
/// path-to-regexp matches it: `:name` matches one segment, and a last `*`, `*name` or `(.*)` everything after.
pub fn excluded(exclusions: &[Exclusion], path: &str, method: &str) -> bool {
    exclusions
        .iter()
        .filter(|exclusion| exclusion.method.as_deref().is_none_or(|only| only == method))
        .any(|exclusion| matches(&exclusion.path, path))
}

fn segments(path: &str) -> Vec<&str> {
    path.split('/').filter(|segment| !segment.is_empty()).collect()
}

fn matches(pattern: &str, path: &str) -> bool {
    let (pattern, path) = (segments(pattern), segments(path));
    for (index, segment) in pattern.iter().enumerate() {
        let rest = index + 1 == pattern.len();
        if rest && (segment.starts_with('*') || segment.ends_with("(.*)")) {
            let literal = if segment.starts_with('*') {
                ""
            } else {
                segment.trim_end_matches("(.*)")
            };
            return path.len() >= index && (literal.is_empty() || path.get(index).is_some_and(|part| part.starts_with(literal)));
        }
        let Some(part) = path.get(index) else {
            return false;
        };
        if !segment.starts_with(':') && segment != part {
            return false;
        }
    }
    pattern.len() == path.len()
}

#[cfg(test)]
mod tests {
    use super::{Exclusion, excluded, root};

    #[test]
    fn applications_are_named_by_their_bootstrap_file_s_src_folder_s_parent() {
        assert_eq!(root("src/main.ts"), "");
        assert_eq!(root("main.ts"), "");
        assert_eq!(root("apps/api/src/main.ts"), "apps/api");
        assert_eq!(root("server/main.ts"), "server");
        assert_eq!(root("apps/resrc/main.ts"), "apps/resrc");
        assert_eq!(root("server/src/workers/api.ts"), "server");
        assert_eq!(root("src/bin/main.ts"), "");
        assert_eq!(root("apps/api/src/nested/src/main.ts"), "apps/api/src/nested");
    }

    #[test]
    fn exclusions_match_parameters_and_trailing_wildcards() {
        let exclude = |path: &str, method: Option<&str>| Exclusion {
            path: path.to_owned(),
            method: method.map(str::to_owned),
        };
        let exclusions = [
            exclude("health", None),
            exclude("/users/:id", Some("GET")),
            exclude("docs/(.*)", None),
            exclude("files/*path", None),
        ];
        assert!(excluded(&exclusions, "/health", "GET"));
        assert!(!excluded(&exclusions, "/health/live", "GET"));
        assert!(excluded(&exclusions, "/users/7", "GET"));
        assert!(!excluded(&exclusions, "/users/7", "DELETE"));
        assert!(excluded(&exclusions, "/docs/api/v1", "GET"));
        assert!(excluded(&exclusions, "/files/a/b", "POST"));
        assert!(!excluded(&exclusions, "/orders", "GET"));
    }
}
