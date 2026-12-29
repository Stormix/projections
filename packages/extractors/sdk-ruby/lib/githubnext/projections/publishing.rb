# frozen_string_literal: true

module GitHubNext
  module Projections
    # Publishing the extractor's one document, the extraction or a failure report
    # (.decisions/0070-extractor-result-file.md): to the file the request names in `result`, written beside it and
    # renamed to it once, so nothing else the process prints can mix with it; else to stdout, as the runner reads it
    # from an extractor that doesn't publish one.
    module Publishing
      # The mode the document is written with: readable by anyone who reaches it, which the private directory the runner
      # puts it in limits to the runner, whose user a container engine may map the extractor's away from (rootless
      # Podman's does).
      MODE = 0o644

      module_function

      # The request's `result` (`{"file", "maxBytes"}`), when it names a file the SDK can publish to; else nil.
      def target(message)
        result = message && message["result"]
        result = result.to_h if result.is_a?(Record)
        return nil unless result.is_a?(Hash)

        file = result["file"]
        most = result["maxBytes"]
        return nil unless file.is_a?(String) && File.absolute_path?(file) && most.is_a?(Integer) && most >= 1

        {file:, max_bytes: most}
      end

      # Publishes `document`, its bytes, whole: to `target`'s file, written to `<file>.tmp` (which must not exist),
      # closed, then renamed to it, and removed when that fails; else to `io`.
      def publish(target, document, io)
        unless target
          io.write(document)
          io.flush
          return
        end
        temporary = "#{target[:file]}.tmp"
        created = false
        begin
          File.open(temporary, File::WRONLY | File::CREAT | File::EXCL | File::BINARY, MODE) do |file|
            created = true
            # Its mode as said, whatever the umask took from it.
            file.chmod(MODE) unless Gem.win_platform?
            file.write(document)
          end
          File.rename(temporary, target[:file])
        rescue Exception # rubocop:disable Lint/RescueException -- whatever stopped it, the temporary file goes
          remove(temporary) if created
          raise
        end
      end

      # Removes the temporary file a failed publication left, so the next one (a failure report) can be written.
      def remove(temporary)
        File.unlink(temporary)
      rescue SystemCallError
        nil
      end
    end
  end
end
