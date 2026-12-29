//! Interim: runs the Elixir built-ins' programs ([`program`]), and checks the paths their inputs declare before Elixir
//! runs ([`paths`]), until the Elixir extractors publish to hex.pm
//! (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`). The built-ins read Elixir source with the
//! Elixir reader they share, `githubnext_projections_elixir`, in their programs.

pub mod paths;
pub mod program;
