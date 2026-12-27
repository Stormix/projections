defmodule Projections.Publishing do
  @moduledoc false
  # Publishing the extractor's one document, the extraction or a failure report (.decisions/0070-extractor-result-file.md):
  # to the file the request names in `result`, written beside it and renamed to it once, so nothing else the process
  # prints can mix with it; else to stdout, as the runner reads it from an extractor that doesn't publish one.

  alias Projections.{Contract, Words}

  @doc false
  # Where the runner asked for the one document: `{file, max_bytes}` when the request's `result` names a file the SDK can
  # publish to, else nil.
  @spec target(Projections.Request.t() | nil) :: {String.t(), pos_integer()} | nil
  def target(%Projections.Request{json: %{"result" => %{"file" => file, "maxBytes" => max}}})
      when is_binary(file) and is_integer(max) and max >= 1 do
    if Path.type(file) == :absolute, do: {file, max}
  end

  def target(_request), do: nil

  @doc false
  # Publishes `document`, the finished extraction's JSON: failing, in the shared words, when it is larger than the
  # runner reads.
  @spec publish_document(Projections.Request.t(), iodata(), IO.device()) :: :ok
  def publish_document(request, document, stdout) do
    target = target(request)
    size = IO.iodata_length(document)

    case target do
      {_file, max_bytes} when size > max_bytes ->
        Projections.Extractor.fail(Words.say(:result_too_large, bytes: size, maxBytes: max_bytes))

      _ ->
        publish(target, document, stdout)
    end
  end

  @doc false
  # Publishes `encoded`, the one document, whole: to the request's result file, written to `<file>.tmp` (which must not
  # exist), closed, then renamed to it; else to `stdout`.
  @spec publish({String.t(), pos_integer()} | nil, iodata(), IO.device()) :: :ok
  def publish(nil, encoded, stdout), do: IO.write(stdout, encoded)

  def publish({file, _max_bytes}, encoded, _stdout) do
    temporary = file <> ".tmp"

    # Readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner, whose
    # user a container engine may map the extractor's away from (rootless Podman's does).
    case File.open(temporary, [:write, :exclusive, :binary]) do
      {:ok, device} ->
        try do
          :ok = IO.binwrite(device, encoded)
        after
          File.close(device)
        end

        File.chmod!(temporary, 0o644)
        File.rename!(temporary, file)

      {:error, reason} ->
        raise File.Error, reason: reason, action: "create the result file", path: temporary
    end
  end

  @doc false
  # The report a failure is published as: its summary, its first error, and the warnings reported before it.
  @spec report(String.t(), Projections.Diagnostic.t() | nil, [Projections.Diagnostic.t()]) ::
          map()
  def report(summary, first, warnings) do
    failure =
      if first,
        do: %{"summary" => summary, "first" => Projections.Diagnostic.to_json(first)},
        else: %{"summary" => summary}

    report = %{"protocolVersion" => Contract.protocol_version(), "failure" => failure}

    if warnings == [],
      do: report,
      else: Map.put(report, "warnings", Enum.map(warnings, &Projections.Diagnostic.to_json/1))
  end
end
