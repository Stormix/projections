//! A controller's routes, as NestJS's router builds each path: the global prefix (unless an exclusion matches), a URI
//! version, the module's `RouterModule` path, the controller's path and the handler's, joined with single slashes. A
//! path, or a URI version, that isn't a literal makes the handler unresolved rather than guessed, with its request
//! method, its path as far as it is known and its enhancers kept.

use crate::application::{Application, Unread, excluded};
use crate::controllers::{Controller, Enhancers, Handler, Paths, Version, Versions};

/// A route a handler serves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Route {
    /// Its application's directory.
    pub application: String,
    /// Its request method: `GET`, `POST`, … (`ALL` for `@All`).
    pub method: String,
    /// Its full path, from `/`.
    pub path: String,
    /// The versions it serves (`VERSION_NEUTRAL` for every one); none when the application doesn't version routes.
    pub versions: Vec<String>,
    /// How the application versions routes: `URI`, `HEADER`, `MEDIA_TYPE` or `CUSTOM`.
    pub versioning: Option<String>,
    pub controller: String,
    /// The controller's file.
    pub file: String,
    pub hosts: Vec<String>,
    /// The controller's enhancers and decorators, then the handler's.
    pub enhancers: Enhancers,
    pub handler: Handler,
}

impl Route {
    /// Its path's parameters: `id` for `/orders/:id`, `path` for `*path`.
    pub fn params(&self) -> Vec<String> {
        self.path
            .split('/')
            .filter_map(|segment| segment.strip_prefix(':').or_else(|| segment.strip_prefix('*')))
            .map(|name| name.trim_end_matches('?').split('(').next().unwrap_or_default().to_owned())
            .filter(|name| !name.is_empty())
            .collect()
    }
}

/// A declaration that couldn't be read: a handler whose path can't be told, or a call configuring routes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unresolved {
    /// Its application's directory.
    pub application: String,
    pub file: String,
    pub line: usize,
    /// What couldn't be read, as written.
    pub text: String,
    pub reason: String,
    /// The controller and handler it is, when it is a handler, and the request method.
    pub controller: Option<String>,
    pub handler: Option<String>,
    pub method: Option<String>,
    /// A handler's paths as far as they are known: the controller's path and the handler's joined, each computed one as
    /// written in `${…}` (`/${ApiPath.Rest}/:id`), without the global prefix, version or module path. None for a
    /// handler that serves no route, or a declaration that isn't a handler.
    pub paths: Vec<String>,
    /// A handler's enhancers, the controller's then its own, as a route lists them; none when `paths` has none.
    pub enhancers: Enhancers,
}

/// A path's parts as far as they are known: each listed one, or the computed argument as written in `${…}`.
fn known(paths: &Paths) -> Vec<String> {
    match paths {
        Paths::Listed(paths) => paths.clone(),
        Paths::Computed(text) => vec![format!("${{{text}}}")],
    }
}

/// A handler's paths as far as they are known: each of the controller's joined to each of the handler's.
fn partial(controller: &Controller, handler: &Handler) -> Vec<String> {
    let handlers = known(&handler.paths);
    known(&controller.paths)
        .iter()
        .flat_map(|base| handlers.iter().map(move |path| join(&[base, path])))
        .collect()
}

/// `parts` joined as NestJS joins a route's path: each without its leading and trailing slashes, the empty ones left
/// out, after a leading slash.
pub fn join(parts: &[&str]) -> String {
    let parts: Vec<&str> = parts
        .iter()
        .map(|part| part.trim_matches('/'))
        .filter(|part| !part.is_empty())
        .collect();
    format!("/{}", parts.join("/"))
}

/// The version a route serves: its path segment when the version is in the path, and the versions recorded.
type Served = (Option<String>, Vec<String>);

/// The versions a handler's routes serve, each one route when the version is in the path; an error is the version
/// as written, when it is computed and in the path.
fn served(controller: &Controller, handler: &Handler, application: Option<&Application>) -> Result<Vec<Served>, String> {
    let Some(versioning) = application.and_then(|application| application.versioning.known()) else {
        return Ok(vec![(None, Vec::new())]);
    };
    let declared = handler
        .versions
        .as_ref()
        .or(controller.versions.as_ref())
        .or(versioning.default.as_ref());
    let versions = match declared {
        None => return Ok(vec![(None, Vec::new())]),
        Some(Versions::Computed(text)) if versioning.in_path() => return Err(text.clone()),
        Some(Versions::Computed(text)) => return Ok(vec![(None, vec![text.clone()])]),
        Some(Versions::Listed(versions)) => versions,
    };
    if !versioning.in_path() {
        return Ok(vec![(None, versions.iter().map(|version| version.name().to_owned()).collect())]);
    }
    Ok(versions
        .iter()
        .map(|version| match version {
            Version::Neutral => (None, vec![version.name().to_owned()]),
            Version::Named(name) => (Some(format!("{}{name}", versioning.prefix)), vec![name.clone()]),
        })
        .collect())
}

/// The routes `controller` declares in `application` (none when it is in none), under each of `module_paths`, and the
/// handlers whose paths can't be told: a handler an ancestor class overrides without a request method decorator, every
/// handler when the application's configuration or the controller's module paths can't be told, and a handler whose
/// path or URI version is computed.
pub fn routes(
    controller: &Controller,
    application: Option<&Application>,
    module_paths: Result<Vec<String>, Unread>,
) -> (Vec<Route>, Vec<Unresolved>) {
    let root = application.map(|application| application.root.clone()).unwrap_or_default();
    let (mut routes, mut unresolved) = (Vec::new(), Vec::new());
    let unread = |handler: &Handler, text: &str, reason: &str| Unresolved {
        application: root.clone(),
        file: handler.inherited.as_ref().map_or(&controller.file, |(_, file)| file).clone(),
        line: handler.line,
        text: text.to_owned(),
        reason: reason.to_owned(),
        controller: Some(controller.class.clone()),
        handler: Some(handler.name.clone()),
        method: Some(handler.method.clone()),
        paths: partial(controller, handler),
        enhancers: controller.enhancers.then(&handler.enhancers),
    };
    let blocked = match &module_paths {
        Err(unread) => Some(unread),
        Ok(_) => application.and_then(Application::unknown),
    };
    let module_paths = module_paths.as_deref().unwrap_or_default();
    for handler in &controller.handlers {
        if let Some(shadow) = &handler.shadowed {
            // NestJS reads the overriding method, which serves no route: there is no path or enhancer to keep.
            let reason = format!("{shadow} overrides it without a request method decorator");
            unresolved.push(Unresolved {
                paths: Vec::new(),
                enhancers: Enhancers::default(),
                ..unread(handler, &format!("{shadow}()"), &reason)
            });
            continue;
        }
        if let Some(Unread { reason, text }) = blocked {
            unresolved.push(unread(handler, text, reason));
            continue;
        }
        let paths = match (&controller.paths, &handler.paths) {
            (Paths::Computed(text), _) => {
                unresolved.push(unread(handler, text, "the controller's path is computed"));
                continue;
            }
            (_, Paths::Computed(text)) => {
                unresolved.push(unread(handler, text, "the path is computed"));
                continue;
            }
            (Paths::Listed(controller), Paths::Listed(handler)) => (controller, handler),
        };
        let served = match served(controller, handler, application) {
            Ok(served) => served,
            Err(text) => {
                unresolved.push(unread(handler, &text, "the version is computed"));
                continue;
            }
        };
        let route = |path: String, versions: Vec<String>| Route {
            application: root.clone(),
            method: handler.method.clone(),
            path,
            versions,
            versioning: application
                .and_then(|application| application.versioning.known())
                .map(|versioning| versioning.kind.clone()),
            controller: controller.class.clone(),
            file: controller.file.clone(),
            hosts: controller.hosts.clone(),
            enhancers: controller.enhancers.then(&handler.enhancers),
            handler: handler.clone(),
        };
        let prefix = application.and_then(|application| application.prefix.known());
        for module in module_paths {
            for base in paths.0 {
                for path in paths.1 {
                    let unversioned = join(&[module, base, path]);
                    for (segment, versions) in &served {
                        let versioned = join(&[segment.as_deref().unwrap_or_default(), &unversioned]);
                        let full = match prefix {
                            Some(prefix) if !excluded(&prefix.exclude, &unversioned, &handler.method) => {
                                join(&[&prefix.prefix, &versioned])
                            }
                            _ => versioned,
                        };
                        routes.push(route(full, versions.clone()));
                    }
                }
            }
        }
    }
    (routes, unresolved)
}
