# frozen_string_literal: true

# The Projections extractor SDK for Ruby (githubnext-projections): write a Projections extractor without handling its
# protocol (docs/contracts/extractors.md).
#
#   require "githubnext/projections"
#
#   GitHubNext::Projections.run do |request|
#     gemfiles = request.files.select { |path| File.basename(path) == "Gemfile" }
#     {entities: gemfiles.map { |path| {id: "bundle:#{path}", kind: "bundle", label: path} }}
#   end
#
# Ruby 3.3 or later, with its standard library alone.

require_relative "projections/version"
require_relative "projections/contract"
require_relative "projections/token_weights"
require_relative "projections/errors"
require_relative "projections/messages"
require_relative "projections/json"
require_relative "projections/record"
require_relative "projections/schema"
require_relative "projections/domains"
require_relative "projections/written"
require_relative "projections/diagnostic"
require_relative "projections/scope_glob"
require_relative "projections/subject"
require_relative "projections/normalization"
require_relative "projections/files"
require_relative "projections/publishing"
require_relative "projections/tools"
require_relative "projections/failure_summary"
require_relative "projections/pipeline"
require_relative "projections/report"
require_relative "projections/request"
require_relative "projections/entry"
