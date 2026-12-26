//! The routes stage: each controller's routes under its application's configuration and its modules' paths.

use crate::Routing;
use crate::application::{Application, Setting, Unread, Versioning, owner};
use crate::controllers::{Controller, Enhancers, Version, Versions};
use crate::routes::{Unresolved, routes};
use anyhow::Result;
use projections_extractor_sdk::Diagnostic;
use serde_json::{Value, json};

impl Routing<'_> {
    /// The paths of the modules that declare `controller`: each its `RouterModule` path, the last one given it, as
    /// NestJS keeps; the empty path when no module with one declares it. Unknown when its application's module paths
    /// can't all be told, or when no module lists it and a module with a path lists controllers that can't be read,
    /// one of which it may be.
    pub fn module_paths_of(&self, controller: &Controller) -> Result<Vec<String>, Unread> {
        let application = owner(&self.applications, &controller.file);
        if let Some(unknown) = application.and_then(|index| self.applications[index].modules.as_ref()) {
            return Err(unknown.clone());
        }
        let routed = |class: &str| self.module_paths.iter().rev().find(|path| path.module == class);
        let mut paths: Vec<String> = Vec::new();
        for module in self.modules.iter().filter(|module| module.controllers.contains(&controller.class)) {
            let path = routed(&module.class).map(|path| path.path.clone()).unwrap_or_default();
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        if !paths.is_empty() {
            return Ok(paths);
        }
        let unread = self.modules.iter().find(|module| {
            let same = owner(&self.applications, &module.file) == application;
            same && routed(&module.class).is_some() && !module.unread.is_empty()
        });
        match unread {
            Some(module) => Err(Unread {
                reason: format!(
                    "{} lists controllers that can't be read, and RouterModule gives it a path",
                    module.class
                ),
                text: module.unread[0].clone(),
            }),
            None => Ok(vec![String::new()]),
        }
    }

    /// The routes stage: each controller's routes in the application whose directory holds it, under its modules'
    /// paths, and the handlers whose paths can't be told; a module with a path whose controllers can't be read is
    /// unresolved.
    pub fn resolve(&mut self) -> Result<()> {
        // A controller outside every application's directory (a shared library's) is mounted by an application the
        // source doesn't name, so when any application has a global prefix or versioning, which apply can't be told.
        let configured = self
            .applications
            .iter()
            .any(|application| !matches!(application.prefix, Setting::Absent) || !matches!(application.versioning, Setting::Absent));
        for controller in &self.controllers {
            let outside = Application {
                prefix: Setting::Unknown(Unread {
                    reason: "it is outside every application's directory, so which application's global prefix and versioning apply can't be told".to_owned(),
                    text: controller.file.clone(),
                }),
                ..Application::new("")
            };
            let application = match owner(&self.applications, &controller.file) {
                Some(index) => Some(&self.applications[index]),
                None if configured => Some(&outside),
                None => None,
            };
            let (routes, unresolved) = routes(controller, application, self.module_paths_of(controller));
            self.routes.extend(routes);
            self.unresolved.extend(unresolved);
            for handler in controller.handlers.iter().filter(|handler| !handler.overridden.is_empty()) {
                let message = format!(
                    "{}.{}: NestJS applies only its first request method decorator, so {} is left out",
                    controller.class,
                    handler.name,
                    handler.overridden.join(", ")
                );
                self.cx
                    .warn(Diagnostic::new(message).at(&controller.file, Some(handler.line as u64)));
            }
        }
        for module in &self.modules {
            let routed = self.module_paths.iter().any(|path| path.module == module.class);
            if !routed {
                continue;
            }
            let root = owner(&self.applications, &module.file).map(|index| self.applications[index].root.clone());
            for text in &module.unread {
                self.unresolved.push(Unresolved {
                    application: root.clone().unwrap_or_default(),
                    file: module.file.clone(),
                    line: module.line,
                    text: text.clone(),
                    reason: format!(
                        "a controller of {}, which RouterModule gives a path, isn't a class name",
                        module.class
                    ),
                    controller: None,
                    handler: None,
                    method: None,
                    paths: Vec::new(),
                    enhancers: Enhancers::default(),
                });
            }
        }
        Ok(())
    }
}

/// A setting as metadata describes it: `null` when absent, and `{"unknown": reason, "text": …}` when it can't be read.
fn setting<T>(setting: &Setting<T>, known: impl Fn(&T) -> Value) -> Value {
    match setting {
        Setting::Absent => Value::Null,
        Setting::Known(value) => known(value),
        Setting::Unknown(unread) => json!({"unknown": unread.reason, "text": unread.text}),
    }
}

/// An application as metadata describes it.
pub(crate) fn describe(application: &Application) -> Value {
    let versions = |versions: &Versions| match versions {
        Versions::Listed(versions) => json!(versions.iter().map(Version::name).collect::<Vec<_>>()),
        Versions::Computed(text) => json!(text),
    };
    let versioning = setting(&application.versioning, |versioning: &Versioning| {
        json!({
            "type": versioning.kind, "prefix": versioning.prefix,
            "defaultVersion": versioning.default.as_ref().map(versions), "carrier": versioning.carrier,
        })
    });
    let prefix = setting(&application.prefix, |prefix| {
        let exclude: Vec<Value> = prefix
            .exclude
            .iter()
            .map(|exclusion| json!({"path": exclusion.path, "method": exclusion.method}))
            .collect();
        json!({"prefix": prefix.prefix, "exclude": exclude})
    });
    let modules = application
        .modules
        .as_ref()
        .map(|unread| json!({"unknown": unread.reason, "text": unread.text}));
    json!({
        "root": application.root, "bootstraps": application.bootstraps, "globalPrefix": prefix, "versioning": versioning,
        "modulePaths": modules,
    })
}
