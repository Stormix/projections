# frozen_string_literal: true

module GitHubNext
  module Projections
    # A path of the examined revision that an extractor may not read, saying why: it leaves the repository, traverses
    # a symbolic link, has a parent that isn't a directory, can't be accessed, or isn't one of the revision's files.
    class ExtractorInputError < Error
      # The path the extractor gave.
      attr_reader :path

      def initialize(message, path)
        super(message)
        @path = path
      end
    end

    # The most `Request#read_bytes` reads unless told otherwise: 32 MiB, as the other SDKs read.
    MAX_READ_BYTES = 32 * 1024 * 1024

    # Paths in the examined revision (the paths-and-processes tier): repository-relative paths that never leave the
    # repository, and files read without following a symbolic link, only when they are the revision's own, as the
    # Rust SDK's `paths`, the C# SDK's `RepositoryPaths` and the Python SDK's do.
    module Paths
      # How much of a file one read takes.
      READ_CHUNK_BYTES = 64 * 1024

      module_function

      # What separates a path's segments: `\` only on Windows; elsewhere it is a character of a file's name, as Git and
      # the file system treat it.
      def split(path)
        Gem.win_platform? ? path.split(%r{[/\\]}, -1) : path.split("/", -1)
      end

      # Whether `path` holds a NUL or starts at a root, or on Windows holds a `:` anywhere: a drive, which a join starts
      # again from wherever it is, or an alternate data stream.
      def leaves_at_once?(path)
        path.include?("\0") || path.start_with?("/") || (Gem.win_platform? && (path.start_with?("\\") || path.include?(":")))
      end

      def outside(relative)
        ExtractorInputError.new("Path must stay within the repository: #{relative}", relative)
      end

      # The segments of the repository-relative `relative`, without `.` and empty ones, refusing one that leaves it.
      def segments(relative)
        segments = split(relative).reject { |segment| ["", "."].include?(segment) }
        raise outside(relative) if leaves_at_once?(relative) || segments.include?("..")

        segments
      end

      # `relative`, a repository-relative path, as a `/`-separated one: `.` and empty segments drop, and the
      # repository's root is `""`. Fails when it is rooted, holds a NUL or has a `..` segment.
      def normalize(relative)
        segments(relative).join("/")
      end

      # `relative`, a path in the project `project` (repository-relative, `""` for the repository's root), as a
      # repository-relative `/`-separated path, joined lexically: `.` and empty segments drop, and each `..` climbs one
      # directory, out of the project if it must, but never out of the repository.
      def join(project, relative)
        raise ArgumentError, "A path is a string, not #{Messages.described(relative)}" unless relative.is_a?(String)
        raise outside(relative) if leaves_at_once?(project) || leaves_at_once?(relative)

        (split(project) + split(relative)).each_with_object([]) do |part, parts|
          next if ["", "."].include?(part)

          if part == ".."
            raise outside(relative) if parts.empty?

            parts.pop
          else
            parts << part
          end
        end.join("/")
      end

      # The file or directory `relative` (repository-relative) names under `root`, checked segment by segment: every
      # parent is a directory, none is a symbolic link (on Windows, a junction either), and the path itself exists and
      # isn't one, unless `allow_missing`. An error's `path` is `given`, the path as the extractor gave it.
      def resolve(root, relative, allow_missing: false, given: relative)
        parts = segments(relative)
        if parts.empty?
          entry = entry(root, relative, given, allow_missing)
          raise ExtractorInputError.new("Cannot access extractor input #{relative}", given) if entry && !File.directory?(root)

          return root
        end
        parts.each_with_index.reduce(root) do |cursor, (segment, index)|
          path = File.join(cursor, segment)
          entry = entry(path, relative, given, allow_missing)
          next path if entry.nil?
          raise ExtractorInputError.new("Extractor input may not traverse symlinks: #{relative}", given) if entry.symlink?
          if index + 1 < parts.length && !entry.directory?
            raise ExtractorInputError.new("Extractor input parent must be a directory: #{relative}", given)
          end

          path
        end
      end

      def entry(path, relative, given, allow_missing)
        File.lstat(path)
      rescue Errno::ENOENT
        return nil if allow_missing

        raise ExtractorInputError.new("Cannot access extractor input #{relative}", given)
      rescue SystemCallError, ArgumentError
        raise ExtractorInputError.new("Cannot access extractor input #{relative}", given)
      end

      # The bytes of the regular file `relative` (repository-relative) under `root`, at most `max_bytes`, never through
      # a symbolic link or junction at any component below `root`, even one swapped in after the path was checked: each
      # component is opened relative to the directory before it (.decisions/0073-reads-open-relative-to-each-directory.md).
      def read_beneath(root, relative, max_bytes = Projections::MAX_READ_BYTES)
        parts = segments(relative)
        path = File.join(root, *parts)
        raise IOError, "Not a regular file: #{path}" if parts.empty?

        NoFollow.read(root, parts, max_bytes, path)
      end
    end
  end
end
