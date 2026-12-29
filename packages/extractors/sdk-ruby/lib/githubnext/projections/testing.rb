# frozen_string_literal: true

require "fileutils"
require_relative "../projections"
require_relative "testing/checks"

module GitHubNext
  module Projections
    # Test helpers for extractors, at test time (`require "githubnext/projections/testing"`): a request for a fixture
    # directory (`fixture_request`), golden files (`match_golden`), and the check for a pipeline composed on top of a
    # built-in's (`compose`), as the other SDKs' harnesses are.
    module Testing
      # The environment variable that makes `match_golden` write golden files rather than compare with them.
      UPDATE_GOLDEN = "PROJECTIONS_UPDATE_GOLDEN"
      # An extension that doesn't preserve the built-in it extends, or an extraction the harness can't read: the shared
      # message says which.
      class PreservationError < Error; end

      # What `compose` answers for the extension's own assertions: both extractions, checked and in ID order, and the
      # IDs of the items the extension adds.
      Composition = Data.define(:built_in, :extraction, :added)

      module_function

      # A request for the revision in `root`, a fixture directory: what the runner would send an extractor for a copy
      # of that revision, its files those under `root` (walked, so a fixture needs no Git repository). Give it to the
      # function your extractor's process runs, instead of reading stdin.
      def fixture_request(root, inputs: {}, trusted: false, id: "fixture")
        absolute = File.expand_path(root)
        definition = {"id" => id, "extractor" => {"command" => ["ruby"]}, "renderer" => "graph", "inputs" => Json.jsonable(inputs)}
        Request.new(
          {
            "protocolVersion" => PROTOCOL_VERSION,
            "projection" => {"id" => id, "definition" => definition},
            "repository" => {"root" => absolute, "checkout" => absolute, "mode" => "materialized"},
            "capabilities" => {"trusted" => trusted, "network" => false}
          }
        )
      end

      # Checks `value` against the golden file `file` (JSON, two-space indented, ending in a newline), and fails,
      # naming the file, when they differ or the file is missing. With `PROJECTIONS_UPDATE_GOLDEN=1` in the
      # environment, it writes the file instead: review each difference before committing it.
      def match_golden(file, value)
        text = "#{::JSON.pretty_generate(Json.jsonable(value))}\n"
        if ENV[UPDATE_GOLDEN] == "1"
          FileUtils.mkdir_p(File.dirname(File.expand_path(file)))
          File.binwrite(file, text)
          return
        end
        expected = begin
          File.binread(file).force_encoding(Encoding::UTF_8)
        rescue Errno::ENOENT
          raise PreservationError, "No golden file #{file}: run with #{UPDATE_GOLDEN}=1 to write it, then review it"
        end
        return if expected == text

        raise PreservationError,
              "#{file} differs from the value: if the change is intended, run with #{UPDATE_GOLDEN}=1 and review the difference"
      end

      # Checks that an extension, a pipeline composed on top of a built-in's, preserves every item the built-in draws,
      # unchanged, keeps its schema and draws the same extraction when run again; answers both extractions and the
      # items it adds (a `Composition`), for the extension's own assertions. `built_in` and `extend` (each anything
      # that responds to `call`) each run a fresh analysis and pipeline, and answer an extraction: a hash, or a
      # `Schema::Extraction`. A block is a documented built-in-specific exception to exact preservation, if any:
      # whether an item the extension changed, given the built-in's and the extension's, still counts as the built-in's.
      def compose(built_in, extend, &equivalent)
        # Checked and copied before the extension runs, which could change what the built-in's run shares with it.
        before = Checks.normalized(Checks.answered(built_in.call))
        drawn = Checks.answered(extend.call)
        raise PreservationError, Messages.say(:extension_changed_schema) unless before["schema"] == drawn["schema"]

        extended = Checks.normalized(drawn)
        repeated = Checks.normalized(Checks.answered(extend.call))
        unless Checks.canonical(extended) == Checks.canonical(repeated)
          raise PreservationError, Messages.say(:extension_not_deterministic)
        end

        Checks.preserved(before, extended, equivalent)
        existing = (before["entities"] + before["relationships"]).to_h { |item| [item["id"], true] }
        added = (extended["entities"] + extended["relationships"]).map { |item| item["id"] }.reject { |id| existing.key?(id) }
        Composition.new(built_in: before, extraction: extended, added: added.sort_by { |id| Normalization.order(id) })
      end

      private_constant :Checks
    end
  end
end
