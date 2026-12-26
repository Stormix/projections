//! The applications stage: each application, and its global prefix, versioning and module paths, read from the calls
//! in its directory. A setting the source doesn't show (a computed argument, calls that disagree, a call outside every
//! application's directory that may configure any of them) is unknown, never absent: every route that depends on it is
//! unresolved rather than given the default.

use crate::application::{self, Application, GlobalPrefix, Setting, Unread, bootstraps, owner};
use crate::controllers::{Enhancers, NEST_CORE, Nest};
use crate::modules::{module_paths, registers};
use crate::routes::Unresolved;
use crate::scan::Call;
use crate::{Routing, SourceFile};
use anyhow::Result;

/// A call that configures an application, and the file it is in.
type Located<'f> = (&'f SourceFile, &'f Call);

fn unresolved(application: &str, (file, call): Located<'_>, reason: &str) -> Unresolved {
    Unresolved {
        application: application.to_owned(),
        file: file.path.clone(),
        line: call.line,
        text: call.text.clone(),
        reason: reason.to_owned(),
        controller: None,
        handler: None,
        method: None,
        paths: Vec::new(),
        enhancers: Enhancers::default(),
    }
}

/// What the calls `read` reads give (`what`, in the plural, names it): absent without calls, and unknown when one
/// can't be read or they disagree, each such call listed as unresolved.
fn agreed<T: PartialEq>(
    application: &str,
    calls: &[Located<'_>],
    read: impl Fn(&Call) -> Result<T, String>,
    what: &str,
    unread: &mut Vec<Unresolved>,
) -> Setting<T> {
    let (mut values, mut failure): (Vec<T>, Option<Unread>) = (Vec::new(), None);
    for located in calls {
        match read(located.1) {
            Ok(value) if !values.contains(&value) => values.push(value),
            Ok(_) => {}
            Err(reason) => {
                unread.push(unresolved(application, *located, &reason));
                failure.get_or_insert(Unread {
                    reason,
                    text: located.1.text.clone(),
                });
            }
        }
    }
    if values.len() > 1 {
        let reason = format!("the application's calls set different {what}");
        for located in calls {
            unread.push(unresolved(application, *located, &reason));
        }
        let text = calls.iter().map(|(_, call)| call.text.as_str()).collect::<Vec<_>>().join("; ");
        return Setting::Unknown(Unread { reason, text });
    }
    match (failure, values.pop()) {
        (Some(failure), _) => Setting::Unknown(failure),
        (None, Some(value)) => Setting::Known(value),
        (None, None) => Setting::Absent,
    }
}

/// The applications `files` bootstrap (the files that call `NestFactory.create`, through the names `core` gives each
/// file's imports), one at the project's root when none does.
fn bootstrapped(files: &[SourceFile], core: &[Nest]) -> Vec<Application> {
    let mut applications: Vec<Application> = Vec::new();
    for (file, core) in files.iter().zip(core) {
        if !file.scanned.calls.iter().any(|call| bootstraps(call, core)) {
            continue;
        }
        let root = application::root(&file.path);
        match applications.iter_mut().find(|application| application.root == root) {
            Some(application) => application.bootstraps.push(file.path.clone()),
            None => {
                let mut application = Application::new(&root);
                application.bootstraps.push(file.path.clone());
                applications.push(application);
            }
        }
    }
    if applications.is_empty() {
        applications.push(Application::new(""));
    }
    applications
}

/// The global prefix `prefixes`, an application's `setGlobalPrefix` calls, set, or `inputs.globalPrefix` (`overridden`)
/// with the exclusions the calls read; unknown while an exclusion can't be read, since it may leave out any route.
fn prefix(
    root: &str,
    prefixes: &[Located<'_>],
    overridden: &Option<Option<String>>,
    unread: &mut Vec<Unresolved>,
) -> Setting<GlobalPrefix> {
    let setting = match overridden {
        Some(None) => return Setting::Absent,
        // The input says the prefix; each call's exclusions still apply, read whether or not its prefix is computed.
        Some(Some(prefix)) => {
            let (mut exclude, mut unknown) = (Vec::new(), Vec::new());
            for (_, call) in prefixes {
                let (read, unread) = application::exclusions(call);
                exclude.extend(read);
                unknown.extend(unread);
            }
            Setting::Known(GlobalPrefix {
                prefix: prefix.clone(),
                exclude,
                unread: unknown,
            })
        }
        None => agreed(root, prefixes, application::global_prefix, "global prefixes", unread),
    };
    let (Setting::Known(global), Some(located)) = (&setting, prefixes.first()) else {
        return setting;
    };
    let reason = "an exclusion from the global prefix is computed";
    for exclusion in &global.unread {
        let mut item = unresolved(root, *located, reason);
        item.text = exclusion.clone();
        unread.push(item);
    }
    match global.unread.first() {
        Some(text) => Setting::Unknown(Unread {
            reason: reason.to_owned(),
            text: text.clone(),
        }),
        None => setting,
    }
}

impl Routing<'_> {
    /// The applications stage: each application the files bootstrap (one at the project's root when none does), the
    /// global prefix and versioning the calls in its directory set (the prefix `global_prefix` sets in place of the
    /// code's, as [`crate::global_prefix`] reads it), and the paths `RouterModule.register` gives modules, NestJS's
    /// calls read from `packages` ([`crate::nest_packages`] and a team's own) and [`NEST_CORE`].
    pub fn configure(&mut self, global_prefix: Option<&str>, packages: &[String]) -> Result<()> {
        let overridden = crate::options::global_prefix(global_prefix);
        let mut packages = packages.to_vec();
        packages.push(NEST_CORE.to_owned());
        let core: Vec<Nest> = self.files.iter().map(|file| Nest::of(&file.scanned.imports, &packages)).collect();
        let mut applications = bootstrapped(&self.files, &core);
        let calls: Vec<(Located<'_>, &Nest)> = self
            .files
            .iter()
            .zip(&core)
            .flat_map(|(file, core)| {
                // NestJS's own `this.config.setGlobalPrefix(prefix)`, inside its `setGlobalPrefix`, configures no application.
                let configuring = |call: &&Call| !application::not_on_an_application(&file.scanned, call);
                file.scanned.calls.iter().filter(configuring).map(move |call| ((file, call), core))
            })
            .collect();
        let owners: Vec<Option<usize>> = calls.iter().map(|((file, _), _)| owner(&applications, &file.path)).collect();
        let mut unread = Vec::new();
        for (index, application) in applications.iter_mut().enumerate() {
            let mine = |method: &str| -> Vec<Located<'_>> {
                calls
                    .iter()
                    .zip(&owners)
                    .filter(|((located, _), owner)| located.1.method() == method && **owner == Some(index))
                    .map(|((located, _), _)| *located)
                    .collect()
            };
            let root = application.root.clone();
            application.prefix = prefix(&root, &mine("setGlobalPrefix"), &overridden, &mut unread);
            application.versioning = agreed(
                &root,
                &mine("enableVersioning"),
                application::versioning,
                "versionings",
                &mut unread,
            );
        }
        for ((located, core), owner) in calls.iter().zip(&owners) {
            let (file, call) = *located;
            // A call outside every application's directory (a shared helper's) may configure any of them.
            let affected: Vec<usize> = match owner {
                Some(index) => vec![*index],
                None => (0..applications.len()).collect(),
            };
            let outside = Unread {
                reason: format!("a call to {} outside every application's directory may set it", call.method()),
                text: call.text.clone(),
            };
            match call.method() {
                "setGlobalPrefix" | "enableVersioning" if owner.is_none() => {
                    unread.push(unresolved("", *located, "it is outside every application's directory"));
                    for index in affected {
                        let application = &mut applications[index];
                        match call.method() {
                            "setGlobalPrefix" if overridden.is_none() => application.prefix = Setting::Unknown(outside.clone()),
                            "enableVersioning" => application.versioning = Setting::Unknown(outside.clone()),
                            _ => {}
                        }
                    }
                }
                _ if registers(call, core) => match module_paths(&file.path, call) {
                    Ok(paths) => self.module_paths.extend(paths),
                    Err(reason) => {
                        let root = owner.map(|index| applications[index].root.clone()).unwrap_or_default();
                        unread.push(unresolved(&root, *located, &reason));
                        for index in affected {
                            let unknown = Unread {
                                reason: format!("a RouterModule.register call can't be read: {reason}"),
                                text: call.text.clone(),
                            };
                            applications[index].modules.get_or_insert(unknown);
                        }
                    }
                },
                _ => {}
            }
        }
        self.unresolved.extend(unread);
        self.applications = applications;
        Ok(())
    }
}
