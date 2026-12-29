# frozen_string_literal: true

require_relative "test_helper"

class GitObjectsTest < Minitest::Test
  Projections = GitHubNext::Projections

  def git(directory, *arguments)
    environment = {"GIT_CONFIG_NOSYSTEM" => "1", "GIT_CONFIG_GLOBAL" => File::NULL}
    output, status = Open3.capture2(environment, "git", "-C", directory, *arguments)
    raise "git #{arguments.join(' ')} failed" unless status.success?

    output.strip
  end

  def test_a_commit_given_as_git_objects_is_listed_and_read_from_its_tree
    Dir.mktmpdir do |directory|
      FileUtils.mkdir_p(File.join(directory, "config"))
      File.binwrite(File.join(directory, "config/routes.rb"), "Rails.application.routes.draw {}\n")
      File.binwrite(File.join(directory, "Gemfile"), "gem 'rails'\n")
      File.symlink("Gemfile", File.join(directory, "Gemfile.link")) unless Gem.win_platform?
      git(directory, "init", "-q")
      git(directory, "add", "-A")
      tree = git(directory, "write-tree")
      request = Fixtures.request(nil, repository: {"mode" => "git-objects", "root" => nil,
                                                   "git" => {"directory" => File.join(directory, ".git"), "tree" => tree}})

      assert_includes request.files, "config/routes.rb"
      assert_equal "gem 'rails'\n", request.read_text("Gemfile")
      assert_raises(IOError) { request.read_text("Gemfile.link") } unless Gem.win_platform?
      assert_raises(Projections::ExtractorInputError) { request.read_text("missing.rb") }
      error = assert_raises(Projections::RequestError) { request.root }
      assert_equal "This request has no repository.root, so the extractor can't read the examined revision", error.message
    end
  end

  def test_a_blob_too_large_to_read_leaves_the_next_read_in_step
    Dir.mktmpdir do |directory|
      large = (Projections.const_get(:GitObjects)::SKIP_CHUNK_BYTES * 3) + 1
      File.binwrite(File.join(directory, "large.bin"), "x" * large)
      File.binwrite(File.join(directory, "small.txt"), "small\n")
      git(directory, "init", "-q")
      git(directory, "add", "-A")
      tree = git(directory, "write-tree")
      request = Fixtures.request(nil, repository: {"mode" => "git-objects", "root" => nil,
                                                   "git" => {"directory" => File.join(directory, ".git"), "tree" => tree}})

      error = assert_raises(IOError) { request.read_bytes("large.bin", max_bytes: large - 1) }
      assert_includes error.message, "exceeds #{large - 1} bytes"
      assert_equal "small\n", request.read_text("small.txt")
      assert_equal large, request.read_bytes("large.bin").bytesize
    end
  end
end
