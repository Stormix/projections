# frozen_string_literal: true

require_relative "lib/githubnext/projections/version"

# The Ruby extractor SDK (.sdks/ruby.yaml), released with Projections at its version.
Gem::Specification.new do |gem|
  gem.name = "githubnext-projections"
  gem.version = GitHubNext::Projections::VERSION
  gem.summary = "Write a Projections extractor in Ruby"
  gem.description = "The extractor SDK for Projections: read an extractor request, run tools under the runner's " \
                    "rules, and publish an extraction, with Ruby's standard library alone."
  gem.authors = ["GitHub Next"]
  gem.homepage = "https://github.com/githubnext/projections/tree/main/packages/extractors/sdk-ruby"
  gem.license = "MIT"
  gem.required_ruby_version = ">= 3.3"
  gem.files = Dir["lib/**/*.rb", "README.md"].sort
  gem.require_paths = ["lib"]
  gem.metadata = {
    "source_code_uri" => "https://github.com/githubnext/projections/tree/main/packages/extractors/sdk-ruby",
    "changelog_uri" => "https://github.com/githubnext/projections/blob/main/CHANGELOG.md",
    "rubygems_mfa_required" => "true"
  }
end
