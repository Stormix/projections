# frozen_string_literal: true

require "open3"

module GitHubNext
  module Projections
    # The revision's files when the runner gave no listing, and the listing it gave.
    module Files
      module_function

      # The revision's own files the runner listed in `file` (`repository.files.file`): a JSON array of paths.
      def listed_before(file)
        names = Json.parse(File.read(file, encoding: Encoding::UTF_8))
        raise Messages.say(:file_list_not_paths, file:) unless names.is_a?(Array) && names.all?(String)

        names
      rescue Json::ParseError
        raise Messages.say(:file_list_not_paths, file:)
      end

      # Files and symbolic links under `directory`, `/`-separated and relative to it, without following symbolic links
      # to directories.
      def walk(directory, prefix = "")
        Dir.children(directory).flat_map do |name|
          path = File.join(directory, name)
          stat = File.lstat(path)
          if stat.directory?
            walk(path, "#{prefix}#{name}/")
          elsif stat.file? || stat.symlink?
            ["#{prefix}#{name}"]
          else
            []
          end
        end
      end

      # What Git lists in the checkout `directory`, relative to it: tracked files and untracked ones it doesn't ignore,
      # that are there.
      def git(directory)
        command = %w[git -c core.fsmonitor=false ls-files -z --cached --others --exclude-standard]
        output, error, status = Open3.capture3(*command, chdir: directory, stdin_data: "", binmode: true)
        raise "git ls-files failed in #{directory}: #{error.strip}" unless status.success?

        # A tracked file deleted from the working tree is listed too, and a nested repository as `name/`.
        output.force_encoding(Encoding::UTF_8).split("\0").select do |name|
          next false if name.empty? || name.end_with?("/")

          path = File.join(directory, name)
          File.symlink?(path) || File.file?(path)
        end
      end
    end
  end
end
