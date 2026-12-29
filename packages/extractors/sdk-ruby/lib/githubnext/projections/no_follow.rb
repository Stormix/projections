# frozen_string_literal: true

module GitHubNext
  module Projections
    # Reading a file beneath a directory without following a symbolic link or junction at any component below it, even
    # one swapped in after the path was checked (.decisions/0073-reads-open-relative-to-each-directory.md): each
    # directory is opened relative to the one before it, held open while the next is, as the runner and the other SDKs
    # read. Ruby's own `File.open` follows every component but the last, so the SDK calls the operating system through
    # Fiddle, which Ruby ships: `openat` with `O_NOFOLLOW` on Linux and macOS, and on Windows `NtCreateFile` relative to
    # each directory's handle, opening each component as itself (`FILE_OPEN_REPARSE_POINT`).
    module NoFollow
      module_function

      # The bytes of the regular file `segments` names under `root`, at most `max_bytes`; `path` names it in errors.
      def read(root, segments, max_bytes, path)
        Gem.win_platform? ? Windows.read(root, segments, max_bytes, path) : Posix.read(root, segments, max_bytes, path)
      end

      # Reads `io` to its end, failing past `max_bytes`: the file may grow while it is read.
      def bounded(io, max_bytes, path)
        data = "".b
        while (chunk = io.read(Paths::READ_CHUNK_BYTES))
          data << chunk
          raise IOError, "#{path} exceeded #{max_bytes} bytes while reading" if data.bytesize > max_bytes
        end
        data
      end

      # `openat` on Linux and macOS.
      module Posix
        module_function

        # `openat(2)`, through Fiddle, loaded once.
        def openat
          @openat ||= begin
            require "fiddle"
            Fiddle::Function.new(Fiddle::Handle::DEFAULT["openat"], [Fiddle::TYPE_INT, Fiddle::TYPE_VOIDP, Fiddle::TYPE_INT],
                                 Fiddle::TYPE_INT)
          end
        end

        # `name` opened relative to the directory `directory` holds, never following a symbolic link there, as an IO.
        def beneath(directory, name, path)
          descriptor = openat.call(directory.fileno, name, File::RDONLY | File::NOFOLLOW | File::NONBLOCK)
          raise SystemCallError.new("Cannot open #{path}", Fiddle.last_error) if descriptor.negative?

          IO.for_fd(descriptor, "rb", autoclose: true)
        end

        def read(root, segments, max_bytes, path)
          held = [File.open(root, File::RDONLY)]
          segments[...-1].each do |segment|
            held << beneath(held.last, segment, path)
            # Only the directory just opened is needed for the next name: one descriptor at a time, however deep.
            held.shift.close
            raise IOError, "Cannot open #{path}: #{segment} is not a directory" unless held.last.stat.directory?
          end
          file = beneath(held.last, segments.last, path)
          held << file
          stat = file.stat
          raise IOError, "Not a regular file: #{path}" unless stat.file?
          raise IOError, "#{path} exceeds #{max_bytes} bytes" if stat.size > max_bytes

          NoFollow.bounded(file, max_bytes, path)
        rescue SystemCallError => error
          raise IOError, "Cannot open #{path}: #{error.message}"
        ensure
          held&.each { |io| io.close unless io.closed? }
        end
      end

      # `NtCreateFile` relative to each directory's handle on Windows, as the Python and C# SDKs open one: a directory
      # that becomes a junction after it was checked is never traversed, as the name looked up is always the next one,
      # in the directory already open, and a reparse point in the file's place is refused as no regular file.
      module Windows
        GENERIC_READ = 0x80000000
        LIST_DIRECTORY = 0x1
        READ_ATTRIBUTES = 0x80
        SYNCHRONIZE = 0x100000
        # Others may read and write, never delete or rename, while a handle is held.
        SHARE = 0x1 | 0x2
        OPEN_EXISTING = 3
        BACKUP_SEMANTICS = 0x02000000
        FILE_OPEN = 1
        CASE_INSENSITIVE = 0x40
        DIRECTORY_FILE = 0x1
        SYNCHRONOUS = 0x20
        OPEN_REPARSE_POINT = 0x00200000
        DIRECTORY = 0x10
        REPARSE_POINT = 0x400
        INVALID_HANDLE = -1
        # The bytes of `BY_HANDLE_FILE_INFORMATION`, and where its attributes and size are.
        INFORMATION_BYTES = 52
        SIZE_HIGH_AT = 32
        SIZE_LOW_AT = 36

        module_function

        # The Windows functions it calls, through Fiddle, loaded once.
        def functions
          @functions ||= begin
            require "fiddle"
            raise IOError, "Reading a revision on Windows needs 64-bit Ruby" unless Fiddle::SIZEOF_VOIDP == 8

            kernel = Fiddle.dlopen("kernel32")
            nt = Fiddle.dlopen("ntdll")
            pointer = Fiddle::TYPE_VOIDP
            word = Fiddle::TYPE_UINT
            handle = Fiddle::TYPE_INTPTR_T
            {
              create: Fiddle::Function.new(kernel["CreateFileW"], [pointer, word, word, pointer, word, word, handle], handle),
              nt_create: Fiddle::Function.new(nt["NtCreateFile"], [pointer, word, pointer, pointer, pointer, word, word, word,
                                                                   word, pointer, word], Fiddle::TYPE_INT),
              status_error: Fiddle::Function.new(nt["RtlNtStatusToDosError"], [Fiddle::TYPE_INT], word),
              information: Fiddle::Function.new(kernel["GetFileInformationByHandle"], [handle, pointer], Fiddle::TYPE_INT),
              read: Fiddle::Function.new(kernel["ReadFile"], [handle, pointer, word, pointer, pointer], Fiddle::TYPE_INT),
              close: Fiddle::Function.new(kernel["CloseHandle"], [handle], Fiddle::TYPE_INT)
            }
          end
        end

        # `bytes` in memory Ruby frees, which no compaction moves.
        def memory(bytes)
          Fiddle::Pointer.malloc(bytes.bytesize, Fiddle::RUBY_FREE).tap { |pointer| pointer[0, bytes.bytesize] = bytes }
        end

        # The handle of `name` opened as itself relative to the directory `parent` is the handle of.
        def beneath(parent, name, access, options)
          text = name.encode(Encoding::UTF_16LE).b
          buffer = memory("#{text}\0\0".b)
          unicode = memory([text.bytesize, text.bytesize + 2, buffer.to_i].pack("SSx4Q"))
          attributes = memory([48, parent, unicode.to_i, CASE_INSENSITIVE, 0, 0].pack("Lx4QQLx4QQ"))
          status_block = memory("\0".b * 16)
          opened = memory("\0".b * 8)
          status = functions[:nt_create].call(opened, access | SYNCHRONIZE, attributes, status_block, nil, 0, SHARE,
                                              FILE_OPEN, options | SYNCHRONOUS | OPEN_REPARSE_POINT, nil, 0)
          raise IOError, "Windows error #{functions[:status_error].call(status)}" if status.negative?

          opened[0, 8].unpack1("q")
        end

        # A handle's attributes and size.
        def information(handle)
          held = memory("\0".b * INFORMATION_BYTES)
          raise IOError, "Windows error #{Fiddle.win32_last_error}" if functions[:information].call(handle, held).zero?

          bytes = held[0, INFORMATION_BYTES]
          [bytes.unpack1("L"), (bytes.unpack1("L", offset: SIZE_HIGH_AT) << 32) | bytes.unpack1("L", offset: SIZE_LOW_AT)]
        end

        def read(root, segments, max_bytes, path)
          held = []
          top = functions[:create].call(root.encode(Encoding::UTF_16LE).b + "\0\0".b, LIST_DIRECTORY | READ_ATTRIBUTES, SHARE,
                                        nil, OPEN_EXISTING, BACKUP_SEMANTICS, 0)
          raise IOError, "Windows error #{Fiddle.win32_last_error}" if top == INVALID_HANDLE

          held << top
          segments[...-1].each do |segment|
            held << beneath(held.last, segment, LIST_DIRECTORY | READ_ATTRIBUTES, DIRECTORY_FILE)
            attributes, = information(held.last)
            if attributes.anybits?(REPARSE_POINT) || attributes.nobits?(DIRECTORY)
              raise IOError, "#{segment} is not a directory reached without a reparse point"
            end
          end
          file = beneath(held.last, segments.last, GENERIC_READ | READ_ATTRIBUTES, 0)
          held << file
          attributes, size = information(file)
          raise IOError, "Not a regular file: #{path}" if attributes.anybits?(REPARSE_POINT | DIRECTORY)
          raise IOError, "#{path} exceeds #{max_bytes} bytes" if size > max_bytes

          contents(file, max_bytes, path)
        rescue IOError => error
          raise IOError, "Cannot open #{path}: #{error.message}"
        ensure
          held&.each { |handle| functions[:close].call(handle) }
        end

        # What the file `handle` holds, failing past `max_bytes`.
        def contents(handle, max_bytes, path)
          buffer = memory("\0".b * Paths::READ_CHUNK_BYTES)
          count = memory("\0".b * 4)
          data = "".b
          loop do
            ok = functions[:read].call(handle, buffer, Paths::READ_CHUNK_BYTES, count, nil)
            raise IOError, "Windows error #{Fiddle.win32_last_error}" if ok.zero?

            read = count[0, 4].unpack1("L")
            break if read.zero?

            data << buffer[0, read]
            raise IOError, "#{path} exceeded #{max_bytes} bytes while reading" if data.bytesize > max_bytes
          end
          data
        end
      end
    end
  end
end
