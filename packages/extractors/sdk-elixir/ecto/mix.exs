defmodule Projections.Ecto.MixProject do
  # The ecto-schema built-in's library, the Hex package githubnext_projections_ecto, public so a team composes its own
  # schema conventions on top of it. Released with Projections at its version. It depends on the Elixir extractor SDK
  # and the reader of Elixir source, beside it in this repository, and on Elixir and OTP alone.
  use Mix.Project

  @version "0.14.0"

  def project do
    [
      app: :githubnext_projections_ecto,
      version: @version,
      elixir: "~> 1.16",
      # Every warning is an error here, never where the package is a dependency (built with MIX_ENV=prod), so a newer
      # Elixir's new warning never stops a team's build.
      elixirc_options: [warnings_as_errors: Mix.env() != :prod],
      start_permanent: false,
      deps: [
        {:githubnext_projections, path: ".."},
        {:githubnext_projections_elixir, path: "../elixir"}
      ],
      description:
        "Read an Elixir application's Ecto schemas and migrations as Projections' ecto-schema does, and compose your own conventions on top.",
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
