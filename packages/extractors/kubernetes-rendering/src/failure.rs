//! Rendering's failures, as the extractors that render report them ([`fail`]): a summary in their own words of what
//! went wrong and what to do, shared where others read it, and the error itself as the first error's message, which
//! stays in the run's log (.decisions/0034-failure-summaries-are-the-sdks-words.md).

use projections_extractor_sdk::{Context, Diagnostic, Failed, fail};

/// `error` reported as failing for `summary`, its own text the first error's message. An error that already reports a
/// failure is kept, so the more precise summary wins.
pub(crate) fn failing(summary: &str, error: anyhow::Error) -> anyhow::Error {
    // A failure added as context is found by the error, not by its chain.
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    fail(summary, Some(Diagnostic::new(format!("{error:#}"))))
}

/// Whether `error` is of a tool that couldn't start, as one that isn't installed can't.
pub(crate) fn not_started(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied))
    })
}

/// What a tool renders, as its failures name it.
#[derive(Clone, Copy)]
pub(crate) enum Tool {
    Helm,
    Kustomize,
}

impl Tool {
    /// Fails unless the invocation `cx` trusts the repository, as rendering with the user's tool needs.
    pub(crate) fn trusted(self, cx: &Context) -> anyhow::Result<()> {
        cx.require_trust().map_err(|error| {
            let summary = match self {
                Tool::Helm => "Rendering the chart needs trust: review the projection, then pass --trust",
                Tool::Kustomize => "Rendering the kustomization needs trust: review the projection, then pass --trust",
            };
            failing(summary, error)
        })
    }

    /// The failure of the tool's run, for `error`: it couldn't start, or it couldn't render.
    pub(crate) fn failed(self, error: anyhow::Error) -> anyhow::Error {
        let summary = match (self, not_started(&error)) {
            (Tool::Helm, true) => "Helm couldn't start: install it, or set inputs.helm.helmPath to its executable",
            (Tool::Helm, false) => "helm template couldn't render the chart: fix what the first error says",
            (Tool::Kustomize, true) => "Kustomize couldn't start: install it, or set inputs.kustomize.kustomizePath to its executable",
            (Tool::Kustomize, false) => "kustomize build couldn't render the kustomization: fix what the first error says",
        };
        failing(summary, error)
    }
}

/// The failure of `helm dependency build`, for `error`: it couldn't start, or couldn't build the chart's dependencies.
pub(crate) fn dependencies(error: anyhow::Error) -> anyhow::Error {
    let summary = if not_started(&error) {
        "Helm couldn't start: install it, or set inputs.helm.helmPath to its executable"
    } else {
        "helm dependency build couldn't build the chart's dependencies: fix what the first error says"
    };
    failing(summary, error)
}

/// The failure of the input `label` that isn't what it must be, for `error`.
pub(crate) fn invalid(label: &str, error: anyhow::Error) -> anyhow::Error {
    let summary = match label {
        "inputs.helm.chart" => "inputs.helm.chart isn't set: set it to the chart's directory, relative to the repository's root",
        "inputs.helm.values" => "inputs.helm.values isn't a list of files: set it to the chart's values files",
        "inputs.helm.helmPath" => "inputs.helm.helmPath isn't a program: set it to Helm's executable, or leave it out",
        "inputs.helm.releaseName" => "inputs.helm.releaseName isn't a release's name: set it, or leave it out",
        "inputs.helm.namespace" => "inputs.helm.namespace isn't a namespace: set it, or leave it out",
        "inputs.kustomize.path" => {
            "inputs.kustomize.path isn't set: set it to the kustomization's directory, relative to the repository's root"
        }
        "inputs.kustomize.kustomizePath" => {
            "inputs.kustomize.kustomizePath isn't a program: set it to Kustomize's executable, or leave it out"
        }
        _ => "An input isn't what it must be: fix the one the first error names",
    };
    failing(summary, error)
}

/// The failure of the input `label`, a path, outside the project, for `error`.
pub(crate) fn outside(label: &str, error: anyhow::Error) -> anyhow::Error {
    failing(
        &format!("{label} isn't within the project: set it relative to the project's root"),
        error,
    )
}
