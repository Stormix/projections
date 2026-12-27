defmodule Projections.MixProject do
  # The Elixir extractor SDK (.sdks/elixir.yaml), the Hex package githubnext_projections. Released with Projections at
  # its version, in lockstep with every other SDK. It depends on Elixir and OTP alone.
  use Mix.Project

  @version "0.13.0"

  def project do
    [
      app: :githubnext_projections,
      version: @version,
      elixir: "~> 1.16",
      elixirc_paths: elixirc_paths(Mix.env()),
      # Every warning is an error here, never where the package is a dependency (built with MIX_ENV=prod), so a newer
      # Elixir's new warning never stops a team's build.
      elixirc_options: [warnings_as_errors: Mix.env() != :prod],
      start_permanent: false,
      deps: [],
      description: "Write a Projections extractor in Elixir without handling its protocol.",
      source_url: "https://github.com/githubnext/projections",
      homepage_url: "https://github.com/githubnext/projections",
      docs: [main: "readme", extras: ["README.md"]],
      package: package()
    ]
  end

  # The Hex package, which scripts/release-asset.mjs packs with these files and links, and check-hex.mjs holds to them.
  defp package do
    [
      files: ~w(lib .formatter.exs mix.exs README.md LICENSE),
      licenses: ["MIT"],
      links: %{"GitHub" => "https://github.com/githubnext/projections"}
    ]
  end

  def application do
    [extra_applications: [:crypto]]
  end

  # The conformance driver (conformance/) builds only for the suite (tools/scripts/sdk-conformance.mjs); the tests'
  # helpers only for the tests. Neither ships.
  defp elixirc_paths(:conformance), do: ["lib", "conformance"]
  defp elixirc_paths(:test), do: ["lib", "test/support"]
  defp elixirc_paths(_), do: ["lib"]
end
