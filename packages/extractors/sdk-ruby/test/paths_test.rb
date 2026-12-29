# frozen_string_literal: true

require_relative "test_helper"

class PathsTest < Minitest::Test
  Projections = GitHubNext::Projections

  def setup
    @root = Dir.mktmpdir
    FileUtils.mkdir_p(File.join(@root, "app/models"))
    File.binwrite(File.join(@root, "app/models/user.rb"), "class User; end\n")
    File.binwrite(File.join(@root, "latin1.txt"), "caf\xE9".b)
    @outside = Dir.mktmpdir
    File.binwrite(File.join(@outside, "secret.rb"), "s3cr3t")
  end

  def teardown
    FileUtils.remove_entry(@root)
    FileUtils.remove_entry(@outside)
  end

  def request(**options)
    Fixtures.request(@root, **options)
  end

  # A directory junction at `path` to `target`, which needs no privilege, unlike a symbolic link.
  def junction(path, target)
    _, status = Open3.capture2e("cmd", "/c", "mklink", "/J", path.tr("/", "\\"), target.tr("/", "\\"))
    flunk "mklink /J #{path} failed" unless status.success?
  end

  def test_a_file_of_the_revision_is_read_by_its_path_in_the_project
    assert_equal "class User; end\n", request.read_text("app/models/user.rb")
    nested = request(repository: {"project" => "app"})
    assert_equal "class User; end\n", nested.read_text("models/../models/user.rb")
    assert_equal "app/models/user.rb", nested.repository_path("./models/user.rb")
  end

  def test_a_path_that_leaves_the_repository_is_refused
    error = assert_raises(Projections::ExtractorInputError) { request(repository: {"project" => "app"}).read_text("../../x") }
    assert_equal "Path must stay within the repository: ../../x", error.message
    assert_equal "../../x", error.path
    assert_raises(Projections::ExtractorInputError) { request.read_text("/etc/passwd") }
  end

  def test_a_symbolic_link_is_never_read_through
    skip "creating a symbolic link needs a privilege on Windows" if Gem.win_platform?
    File.symlink(@outside, File.join(@root, "linked"))
    File.symlink(File.join(@outside, "secret.rb"), File.join(@root, "app/secret.rb"))

    error = assert_raises(Projections::ExtractorInputError) { request.read_text("linked/secret.rb") }
    assert_equal "Extractor input may not traverse symlinks: linked/secret.rb", error.message
    assert_raises(Projections::ExtractorInputError) { request.read_text("app/secret.rb") }
  end

  def test_a_directory_swapped_for_a_link_after_the_check_is_not_followed
    skip "creating a symbolic link needs a privilege on Windows" if Gem.win_platform?
    FileUtils.mkdir_p(File.join(@root, "swapped"))
    File.binwrite(File.join(@root, "swapped/secret.rb"), "own")
    FileUtils.remove_entry(File.join(@root, "swapped"))
    File.symlink(@outside, File.join(@root, "swapped"))

    # What a check by path would let through: the read itself opens each directory without following a link.
    error = assert_raises(IOError) { Projections.const_get(:Paths).read_beneath(@root, "swapped/secret.rb") }
    assert_match(/\ACannot open #{Regexp.escape(File.join(@root, 'swapped/secret.rb'))}/, error.message)
  end

  # A swap at each point of the read itself: before the directory is opened, and between opening it and its file. The
  # first fails the read; the second still reads the directory that was opened, now moved. Neither reads outside.
  def test_a_directory_swapped_for_a_link_during_the_read_is_never_read_through
    skip "creating a symbolic link needs a privilege on Windows" if Gem.win_platform?
    require "minitest/mock"
    posix = Projections.const_get(:NoFollow).const_get(:Posix)
    original = posix.method(:beneath)
    [[1, nil], [2, "own"]].each do |at, read|
      FileUtils.rm_rf([File.join(@root, "swapped"), File.join(@root, "moved")])
      FileUtils.mkdir_p(File.join(@root, "swapped"))
      File.binwrite(File.join(@root, "swapped/secret.rb"), "own")
      calls = 0
      swap = lambda do |directory, name, path|
        calls += 1
        if calls == at
          File.rename(File.join(@root, "swapped"), File.join(@root, "moved"))
          File.symlink(@outside, File.join(@root, "swapped"))
        end
        original.call(directory, name, path)
      end
      reading = -> { posix.stub(:beneath, swap) { Projections.const_get(:Paths).read_beneath(@root, "swapped/secret.rb") } }

      if read
        assert_equal read, reading.call, "swapped at open #{at}"
      else
        assert_raises(IOError, "swapped at open #{at}") { reading.call }
      end
      assert_equal at, calls
    end
  end

  def test_a_junction_is_never_read_through
    skip "a junction is Windows'" unless Gem.win_platform?
    junction(File.join(@root, "linked"), @outside)

    assert_raises(Projections::ExtractorInputError, IOError) { request.read_text("linked/secret.rb") }
    # What a check by path would let through: the read itself opens each directory as itself, never a junction's target.
    assert_raises(IOError) { Projections.const_get(:Paths).read_beneath(@root, "linked/secret.rb") }
  end

  def test_a_file_outside_the_scope_or_the_revision_is_refused
    scoped = request(repository: {"scope" => ["lib"]})
    error = assert_raises(Projections::ExtractorInputError) { scoped.read_text("app/models/user.rb") }
    assert_equal "The extractor read app/models/user.rb, outside its declared scope (lib); declare it in the " \
                 "definition's scope", error.message
    listed = File.join(Dir.mktmpdir, "files.json")
    File.binwrite(listed, '["latin1.txt"]')
    error = assert_raises(Projections::ExtractorInputError) do
      request(repository: {"files" => {"file" => listed}}).read_text("app/models/user.rb")
    end
    assert_equal "app/models/user.rb is not a file of the examined revision (it doesn't exist, or Git ignores it)",
                 error.message
  end

  def test_a_file_too_large_or_not_utf8_is_an_io_error
    assert_raises(IOError) { request.read_bytes("app/models/user.rb", max_bytes: 4) }
    assert_raises(IOError) { request.read_text("latin1.txt") }
    assert_equal "caf\xE9".b, request.read_bytes("latin1.txt")
  end

  def test_a_directory_resolves_to_where_it_is_on_disk
    assert_equal File.join(@root, "app", "models"), request.resolve_path("app/models")
    assert_raises(Projections::ExtractorInputError) { request.resolve_path("app/views") }
    assert_equal File.join(@root, "app", "views"), request.resolve_path("app/views", allow_missing: true)
  end
end
