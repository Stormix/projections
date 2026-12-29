defmodule Projections.Request do
  @moduledoc """
  The extractor request: what the runner asks of the extractor, with accessors for what extractors
  usually read. `json` is the request as JSON (a map with string keys), so every field of the
  protocol is there to read; `message/1` is it as the protocol's record,
  `Projections.Schema.Request`.

  A request also keeps what the extractor reports as it runs: the warnings it gives (`warn/2`) and
  the subject anchors it checks (`subject_exists?/2`, `subject_matches?/2`), which `finish/2`
  reports in the extraction. Any process may read it and report to it.

  `Projections.Extractor.run/2` reads the request and writes the extraction; read one yourself with
  `read!/1` or `read_stdin!/0` to test an extractor or run it another way.
  """

  alias Projections.{
    Contract,
    Diagnostic,
    JSON,
    Normalization,
    RequestError,
    RevisionFiles,
    Subject,
    Words
  }

  defstruct [:json, :state, log: :stderr]

  @typedoc """
  A request: `json` is it as JSON; `state` what the extractor has reported to it; `log` the device
  its warnings are written to (stderr).
  """
  @type t :: %__MODULE__{json: map(), state: :ets.tid(), log: IO.device()}

  # How many characters of stdin one read takes.
  @chunk_characters 64 * 1024

  @doc """
  The request `text` holds, or `{:error, %Projections.RequestError{}}` saying, in the words every
  SDK says, why it holds none.
  """
  @spec read(binary(), keyword()) :: {:ok, t()} | {:error, RequestError.t()}
  def read(text, options \\ []) do
    {:ok, read!(text, options)}
  rescue
    error in RequestError -> {:error, error}
  end

  @doc """
  The request `text` holds; raises `Projections.RequestError` when it isn't JSON, isn't an object,
  or speaks another protocol version. `log:` is the device its warnings are written to, stderr
  unless it names another.
  """
  @spec read!(binary(), keyword()) :: t()
  def read!(text, options \\ []) when is_binary(text) do
    value =
      case JSON.decode(text) do
        {:ok, value} -> value
        {:error, error} -> raise RequestError, Words.say(:request_not_json, error: error.message)
      end

    unless is_map(value), do: raise(RequestError, Words.say(:request_not_object))
    version = Contract.protocol_version()

    case Map.fetch(value, "protocolVersion") do
      {:ok, actual} when is_number(actual) and actual == version ->
        :ok

      {:ok, other} ->
        raise RequestError,
              Words.say(:request_protocol_version,
                version: Words.quoted(other),
                protocolVersion: version
              )

      :error ->
        raise RequestError, Words.say(:request_no_protocol_version, protocolVersion: version)
    end

    %__MODULE__{
      json: value,
      state: :ets.new(__MODULE__, [:set, :public]),
      log: Keyword.get(options, :log, :stderr)
    }
  end

  @doc """
  The request the runner writes on stdin (or on `device`), read whole, up to
  `Projections.Contract.max_request_bytes/0`; raises `Projections.RequestError` when it can't be
  read, as `read!/2` does, and when stdin is a terminal, which no runner writes to. Takes the
  options `read!/2` takes.
  """
  @spec read_stdin!(IO.device(), keyword()) :: t()
  def read_stdin!(device \\ :stdio, options \\ []) do
    if device == :stdio and terminal?(), do: raise(RequestError, Words.say(:no_request))
    device |> read_bounded([], 0) |> read!(options)
  end

  defp terminal? do
    case :io.getopts(:standard_io) do
      options when is_list(options) -> Keyword.get(options, :stdin) == true
      _ -> false
    end
  end

  defp read_bounded(device, chunks, size) do
    case IO.read(device, @chunk_characters) do
      :eof ->
        chunks |> Enum.reverse() |> IO.iodata_to_binary()

      {:error, reason} ->
        raise RequestError, "The extractor request on stdin could not be read: #{inspect(reason)}"

      chunk ->
        size = size + byte_size(chunk)

        if size > Contract.max_request_bytes() do
          raise RequestError,
                "The extractor request on stdin is larger than #{Contract.max_request_bytes()} bytes, the most an extractor reads"
        end

        read_bounded(device, [chunk | chunks], size)
    end
  end

  @doc """
  The request as the protocol's record, `Projections.Schema.Request`: every field it knows typed,
  and those it doesn't in `extra`.
  """
  @spec message(t()) :: Projections.Schema.Request.t()
  def message(%__MODULE__{json: json}), do: Projections.Schema.Request.from_json(json)

  @doc "`repository`: where the examined revision is and what it is, as JSON."
  @spec repository(t()) :: map()
  def repository(%__MODULE__{json: json}), do: object(json["repository"])

  @doc "The definition's project, relative to the repository's root and `/`-separated; `\"\"` for the root."
  @spec project(t()) :: String.t()
  def project(request) do
    case repository(request)["project"] do
      project when is_binary(project) -> project
      _ -> ""
    end
  end

  @doc """
  The examined revision's root directory (`repository.root`); raises `Projections.RequestError`
  when the request has none, as when the runner gives the revision as Git objects.
  """
  @spec repository_root(t()) :: String.t()
  def repository_root(request) do
    case repository(request)["root"] do
      root when is_binary(root) and root != "" -> root
      _ -> raise RequestError, Words.say(:no_root)
    end
  end

  @doc """
  The project's directory in the examined revision: read its files here, and give evidence
  relative to it.
  """
  @spec root(t()) :: String.t()
  def root(request), do: within(repository_root(request), project(request))

  @doc "The project's directory where its dependencies are installed (`repository.checkout`), or nil."
  @spec checkout(t()) :: String.t() | nil
  def checkout(request) do
    case repository(request)["checkout"] do
      checkout when is_binary(checkout) and checkout != "" -> within(checkout, project(request))
      _ -> nil
    end
  end

  @doc """
  The extractor's own cache directory for its projection (also `PROJECTIONS_EXTRACTOR_CACHE`), or
  nil: kept across runs and revisions for what it builds and downloads, never its extractions.
  """
  @spec cache_directory(t()) :: String.t() | nil
  def cache_directory(%__MODULE__{json: json}) do
    case object(json["cache"])["directory"] do
      directory when is_binary(directory) and directory != "" -> directory
      _ -> nil
    end
  end

  @doc "The projection's ID."
  @spec id(t()) :: String.t() | nil
  def id(%__MODULE__{json: json}), do: object(json["projection"])["id"]

  @doc "The projection's definition, as JSON."
  @spec definition(t()) :: map()
  def definition(%__MODULE__{json: json}), do: object(object(json["projection"])["definition"])

  @doc "The definition's `inputs`, or `%{}`."
  @spec inputs(t()) :: map()
  def inputs(request), do: object(definition(request)["inputs"])

  @doc "Whether the run is trusted (`--trust`)."
  @spec trusted?(t()) :: boolean()
  def trusted?(%__MODULE__{json: json}), do: object(json["capabilities"])["trusted"] == true

  @doc """
  Raises `Projections.TrustRequiredError` unless the run is trusted (`--trust`): call it
  immediately before running ecosystem tools or repository code. `run/3` calls it unless told the
  tool runs no repository code.
  """
  @spec require_trust!(t()) :: :ok
  def require_trust!(request) do
    if trusted?(request) do
      :ok
    else
      name = definition(request)["id"] || "Extractor"

      raise Projections.TrustRequiredError,
            "#{name} executes ecosystem tools or repository code; review it and pass --trust."
    end
  end

  @doc """
  The most a tool may write to stdout: what the extractor itself may write, the definition's
  `execution.maxOutputBytes` (`Projections.Contract.default_stdout/0` unless it says otherwise,
  never more than `Projections.Contract.max_stdout/0`).
  """
  @spec max_tool_output(t()) :: pos_integer()
  def max_tool_output(request), do: Projections.Tool.max_output(definition(request))

  @doc "The names of the environment variables the definition grants its tools (`execution.environment`)."
  @spec granted_variables(t()) :: [String.t()]
  def granted_variables(request), do: Projections.Tool.granted(definition(request))

  @doc """
  The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`,
  the temporary directory and toolchain caches the runner gives the extractor, and on Windows its
  machine locations and user folder stand-ins) plus each of `names` (by default the definition's
  grants) this process has, all with this process's values.
  """
  @spec tool_environment(t(), [String.t()] | nil) :: %{String.t() => String.t()}
  def tool_environment(request, names \\ nil),
    do: Projections.Tool.environment(names || granted_variables(request))

  @doc """
  Runs `tool` (a path, or a name found on `PATH`) with `arguments`, each passed as it is, never
  through a shell, and waits for it; returns a `Projections.ToolOutput`.

  It checks trust first (`require_trust!/1`, unless `require_trust: false`, for a tool that runs no
  repository code), and runs in the project's directory unless `cwd:` names another, with
  `tool_environment/2` and `env:` (a map of more variables) over it, its stdout bounded by
  `max_tool_output/1` (and `max_stdout:`, never more), reading `stdin:` (a binary). When it fails it
  raises `Projections.ToolNotStartedError`, `Projections.ToolFailedError`,
  `Projections.ToolOutputTooLargeError` or `Projections.ToolError`, which a failure's summary says
  only in the SDK's words, led by `purpose:`: what the extractor was doing, in your words
  (`purpose: "Building the application"` gives `Building the application failed: mix exited with
  exit code 1`), in either summaries mode. The summary is shared beyond the run's log: you are
  responsible for `purpose:` holding no tool output and no secret. A blank one is none.
  """
  @spec run(t(), String.t(), [String.t()], keyword()) :: Projections.ToolOutput.t()
  def run(request, tool, arguments \\ [], options \\ []) do
    if Keyword.get(options, :require_trust, true), do: require_trust!(request)
    extraction = max_tool_output(request)
    max_stdout = options[:max_stdout]

    # The run's own cap, when it is lower than the extraction's and so the limit the tool is held to.
    capped = is_integer(max_stdout) and max_stdout < extraction

    Projections.Tool.run(tool, arguments,
      purpose: options[:purpose],
      cwd: options[:cwd] || root(request),
      stdin: options[:stdin],
      environment: Map.merge(tool_environment(request), Map.new(options[:env] || %{})),
      limit: if(capped, do: max_stdout, else: extraction),
      extraction_limit: if(capped, do: extraction)
    )
  end

  @doc """
  Estimates how many tokens a language model counts in `text`, with the estimator version and
  family the definition's `tokens` names (`family` overrides its family). A definition without
  `tokens` raises `ArgumentError`: the version is never implicit, so an extraction's estimates are
  the same in every release.
  """
  @spec estimate_tokens(t(), String.t(), String.t() | nil) :: Projections.TokenEstimate.t()
  def estimate_tokens(request, text, family \\ nil) do
    case definition(request)["tokens"] do
      %{"estimator" => estimator} = settings ->
        Projections.Tokens.estimate(text, estimator, family || settings["family"])

      _ ->
        raise ArgumentError,
              Words.say(:tokens_need_estimator, function: "Projections.Request.estimate_tokens/3")
    end
  end

  @doc """
  `relative`, a path in the project, as a repository-relative `/`-separated path: `..` may leave
  the project, but never the repository, which raises `Projections.ExtractorInputError`.
  """
  @spec repository_path(t(), String.t()) :: String.t()
  def repository_path(request, relative), do: Projections.Paths.join(project(request), relative)

  @doc """
  Where `relative`, a path in the project, is on disk: in the revision's directory, reached through
  directories alone, never a symlink, and existing unless `allow_missing: true`; else
  `Projections.ExtractorInputError` says why. Use it for a directory to run a tool in; read files
  with `read_file/3`.
  """
  @spec resolve_path(t(), String.t(), keyword()) :: String.t()
  def resolve_path(request, relative, options \\ []) do
    normalized = repository_path(request, relative)

    Projections.Paths.resolve(
      repository_root(request),
      normalized,
      relative,
      Keyword.get(options, :allow_missing, false)
    )
  end

  @doc "The most `read_file/3` reads unless told otherwise: 32 MiB, as the other SDKs read."
  @spec max_read_bytes() :: pos_integer()
  def max_read_bytes, do: 32 * 1024 * 1024

  @doc """
  The bytes of `relative`, a file of the revision (a path in the project), at most `max_bytes:`
  (`max_read_bytes/0`), as `{:ok, binary}`, or `{:error, exception}` saying why it can't be read.

  It is read only when it is one of the revision's own files: within the declared scope, and among
  its `files/1` (a file Git ignores in a checkout isn't one); never through a symlink. A commit the
  runner gives as Git objects is read from them. On disk, Erlang can't open a file without
  following a symlink at some component of its path, so the SDK reads only from the copy with no
  links in it the runner gives (`repository.linkFree.root`), which a definition asks for by naming
  every operating system in its extractor's `linkFree`; without one, a
  read is refused rather than risked.
  """
  @spec read_file(t(), String.t(), keyword()) :: {:ok, binary()} | {:error, Exception.t()}
  def read_file(request, relative, options \\ []) do
    {:ok, read_file!(request, relative, options)}
  rescue
    error in Projections.ExtractorInputError -> {:error, error}
  end

  @doc """
  `read_file/3`, raising `Projections.ExtractorInputError` for a path refused, a file that can't
  be read, or one larger than `max_bytes:`.
  """
  @spec read_file!(t(), String.t(), keyword()) :: binary()
  def read_file!(request, relative, options \\ []) do
    Projections.Reads.read!(request, relative, Keyword.get(options, :max_bytes, max_read_bytes()))
  end

  @doc """
  `relative`, a UTF-8 file of the revision, read as `read_file!/3` reads it; a file that isn't
  UTF-8 raises `Projections.ExtractorInputError`. A leading byte order mark is kept.
  """
  @spec read_text!(t(), String.t(), keyword()) :: String.t()
  def read_text!(request, relative, options \\ []) do
    data = read_file!(request, relative, options)

    unless String.valid?(data) do
      raise Projections.ExtractorInputError,
        message: "Cannot read UTF-8 extractor input #{relative}",
        path: relative
    end

    data
  end

  @doc """
  The project's files in the examined revision, project-relative, `/`-separated and in byte order.

  Only those in `repository.scope` when it declares one. They are the revision's own files, what
  Git lists for it (a commit's tree; in the working tree, tracked files and untracked ones it
  doesn't ignore), and the build output the definition declares (`repository.buildOutputs`), even
  where Git ignores it. The runner lists them before any prepare step runs (`repository.files`), so
  they are the same in every workspace mode, and installed dependencies and generated files are
  never among them, though they stay on disk to read by path. List the revision's files with this
  rather than walking `root/1` or running `git ls-files` yourself, which fails in a copy. A commit
  the runner gives as Git objects (`repository.mode` `git-objects`), with no `root`, is listed from
  its tree.
  """
  @spec files(t()) :: [String.t()]
  def files(request) do
    cached(request, :files, fn ->
      repository = repository(request)
      scope = repository["scope"]
      scope = if is_list(scope), do: MapSet.new(scope), else: nil
      project = project(request)
      prefix = if project == "", do: "", else: project <> "/"

      request
      |> revision_names()
      |> Enum.filter(&(String.starts_with?(&1, prefix) and in_scope?(&1, scope)))
      |> Enum.map(&binary_part(&1, byte_size(prefix), byte_size(&1) - byte_size(prefix)))
      |> Enum.uniq()
      |> Enum.sort()
    end)
  end

  @doc false
  # The declared scope's paths, normalized, as a set: what `read_file/3` checks a path and its parents against.
  @spec scope_set(t()) :: MapSet.t(String.t())
  def scope_set(request) do
    cached(request, :scope_set, fn ->
      MapSet.new(repository(request)["scope"] || [], &Projections.Paths.normalize/1)
    end)
  end

  @doc false
  # The revision's own files, normalized, as a set: those `read_file/3` may read, in the project or outside it.
  @spec revision_set(t()) :: MapSet.t(String.t())
  def revision_set(request) do
    cached(request, :revision_set, fn ->
      MapSet.new(revision_names(request), &Projections.Paths.normalize/1)
    end)
  end

  defp in_scope?(_path, nil), do: true

  defp in_scope?(path, scope) do
    MapSet.member?(scope, path) or
      Enum.any?(:binary.matches(path, "/"), fn {index, _} ->
        MapSet.member?(scope, binary_part(path, 0, index))
      end)
  end

  # The revision's own files, repository-relative, with the build outputs the definition declares: what `files/1` lists,
  # before it narrows them to the project and the scope. Listed from the repository's root, so a revision from before a
  # nested project existed has no files in it.
  defp revision_names(request) do
    repository = repository(request)
    outputs = repository["buildOutputs"]
    listing = get_in(repository, ["files", "file"])

    names =
      if repository["mode"] == "git-objects" and not (is_binary(listing) and listing != ""),
        do: Projections.GitObjects.files(Projections.GitObjects.of(request)),
        else: RevisionFiles.names(repository)

    names ++ if(is_list(outputs), do: outputs, else: [])
  end

  @doc """
  Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest,
  a schema file), is one of the project's `files/1` or a folder holding some.

  `finish/2` reports the subject's `presence`: `absent` when no anchor checked exists (the
  extraction must then have no items, and names those anchors in `missingInputs`), else `present`,
  when anchors checked beside one that exists, such as a fallback location, aren't missing. Don't
  check inputs whose absence leaves the subject in place this way. An anchor that isn't a
  project-relative path, or that is outside a declared scope, raises `ArgumentError`.
  """
  @spec subject_exists?(t(), String.t()) :: boolean()
  def subject_exists?(request, path), do: Subject.exists?(request, path)

  @doc """
  `subject_exists?/2` for a glob anchor: whether `pattern` (`*` within a folder, `**` across
  folders, `?` one character) matches one of the project's `files/1`. One that matches none is a
  missing input when no anchor exists. Like a path anchor, a pattern without a wildcard outside a
  declared scope is an error; one with a wildcard is matched within the scope.
  """
  @spec subject_matches?(t(), String.t()) :: boolean()
  def subject_matches?(request, pattern), do: Subject.matches?(request, pattern)

  @doc """
  `subject_matches?/2` among `files`, those of the project's `files/1` that hold the subject, as the
  extractor finds it: whether `pattern` matches one of them. For a subject that only some files
  matching a pattern hold, such as Elixir sources that declare a schema among every `lib/**/*.ex`.
  """
  @spec subject_matches?(t(), String.t(), [String.t()]) :: boolean()
  def subject_matches?(request, pattern, files) when is_list(files),
    do: Subject.matches?(request, pattern, files)

  @doc """
  `subject_matches?/2` for alternative globs an extractor discovers its subject with when its
  inputs don't name it, such as `**/mix.exs` and `**/rebar.config`: whether any matches one of the
  project's `files/1`. Those that match are the anchors, so an alternative the revision doesn't use
  isn't recorded as missing; when none matches, every one is. An alternative without a wildcard
  outside a declared scope isn't one this extractor can check, so it is left out, and it is an
  error only when every one is.
  """
  @spec subject_matches_any?(t(), [String.t()]) :: boolean()
  def subject_matches_any?(request, patterns), do: Subject.matches_any?(request, patterns)

  @doc """
  Reports `warning` about the examined revision without failing: a message, or a
  `Projections.Diagnostic` (or a map of its fields) with a `message` and, where known, its `path`
  (relative to the project), `line`, `column` and `code`. The extraction is written with it among
  its `warnings`, which Projections records with the saved extraction's limitations; it also goes
  to stderr. At most `Projections.Contract.max_warnings/0` are kept.
  """
  @spec warn(t(), Diagnostic.t() | String.t() | map()) :: :ok
  def warn(%__MODULE__{state: state, log: log}, warning) do
    diagnostic = Diagnostic.new(warning, "A warning")
    IO.write(log, "warning: #{Diagnostic.text(diagnostic)}\n")
    count = :ets.update_counter(state, :warnings, 1, {:warnings, 0})
    if count <= Contract.max_warnings(), do: :ets.insert(state, {{:warning, count}, diagnostic})
    :ok
  end

  @doc "The warnings reported so far, in the order they were, at most `Projections.Contract.max_warnings/0`."
  @spec warnings(t()) :: [Diagnostic.t()]
  def warnings(%__MODULE__{state: state}) do
    state
    |> :ets.match({{:warning, :"$1"}, :"$2"})
    |> Enum.sort()
    |> Enum.map(fn [_count, diagnostic] -> diagnostic end)
  end

  @doc """
  `extraction` checked and finished, as the runner reads it: a map with string keys, its
  `protocolVersion` and `schema` (`graph/v0` unless it names another), its entities and
  relationships each checked and listed in order of ID, and the subject's `presence` and the
  anchors it lacks in `missingInputs` filled in from the checks made of it. Raises `ArgumentError`,
  in the words every SDK says, when it isn't well formed.

  `extraction` is a map or keyword list of the extraction's fields (`entities:`, `relationships:`,
  `schema:`, `metadata:`, `missing_inputs:` …) or a `Projections.Schema.Extraction`. Entities and
  relationships are each a list of items, or a map of them keyed by ID; an item is a map with the
  protocol's keys (`"id"`, `"kind"`, `"label"`, or atoms named the same) or a
  `Projections.Schema.Entity` or `Projections.Schema.Relationship`. Every entity needs `kind` and
  `label`; every relationship `kind`, `from` and `to`.
  """
  @spec finish(t(), term()) :: map()
  def finish(request, extraction),
    do: extraction |> Normalization.normalize() |> Subject.with_subject(Subject.found(request))

  @doc """
  The finished extraction (`finish/2`) as the document the extractor writes: its JSON, with the
  warnings reported so far beside it, which Projections takes off before reading it. In its items'
  `data` and its `metadata`, each number past JavaScript's safe-integer range (an integer outside
  ±(2^53 − 1), or an integer-valued float of that magnitude) is written as an exact number,
  `{"exactNumber": "<text>"}`, and a real object that looks like one is escaped with `~` ("Exact
  numbers" and "Reserved forms" in the extractions contract).
  """
  @spec document(t(), map()) :: iodata()
  def document(request, finished) do
    written = Projections.ExactNumbers.written(finished)
    warnings = Enum.map(warnings(request), &Diagnostic.to_json/1)
    JSON.encode!(if warnings == [], do: written, else: Map.put(written, "warnings", warnings))
  end

  @doc """
  Writes the finished extraction (`finish/2`), with the warnings beside it, as the extractor's one
  document: to the file the request names in `result`, or else to stdout. Once: a second write
  raises, as does a document larger than the runner reads. Without a result file it is written to
  `device`, stdout unless it names another. `Projections.Extractor.run/2` writes the extraction its
  extractor returns this way.
  """
  @spec write(t(), map(), IO.device()) :: :ok
  def write(%__MODULE__{state: state} = request, finished, device \\ :stdio) do
    unless :ets.insert_new(state, {:written, true}) do
      raise ArgumentError,
            Words.say(:result_written_twice, function: "Projections.Request.write/3")
    end

    Projections.Publishing.publish_document(request, document(request, finished), device)
  end

  # What `compute` gives, computed once per request.
  defp cached(%__MODULE__{state: state}, key, compute) do
    case :ets.lookup(state, {:cached, key}) do
      [{_, value}] ->
        value

      [] ->
        value = compute.()
        :ets.insert(state, {{:cached, key}, value})
        value
    end
  end

  defp within(directory, ""), do: directory
  defp within(directory, project), do: Path.join([directory | String.split(project, "/")])

  defp object(value) when is_map(value), do: value
  defp object(_value), do: %{}
end
