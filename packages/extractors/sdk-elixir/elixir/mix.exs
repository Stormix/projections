defmodule Projections.Elixir.MixProject do
  # The reader of Elixir source the Elixir built-ins share, the Hex package githubnext_projections_elixir. Released with
  # Projections at its version. It depends on Elixir and OTP alone.
  use Mix.Project

  @version "0.14.0"

  def project do
    [
      app: :githubnext_projections_elixir,
      version: @version,
      elixir: "~> 1.16",
      # Every warning is an error here, never where the package is a dependency (built with MIX_ENV=prod), so a newer
      # Elixir's new warning never stops a team's build.
      elixirc_options: [warnings_as_errors: Mix.env() != :prod],
      start_permanent: false,
      deps: [],
      description: "Read Elixir source as Projections' Elixir extractors do, without running it.",
      source_url: "https://github.com/githubnext/projections",
      homepage_url: "https://github.com/githubnext/projections",
      package: [
        files: ~w(lib .formatter.exs mix.exs README.md LICENSE),
        licenses: ["MIT"],
        links: %{"GitHub" => "https://github.com/githubnext/projections"}
      ]
    ]
  end

  def application, do: []
end
