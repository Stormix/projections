defmodule Projections.Basis do
  @moduledoc """
  What a generated value was generated from (docs/design/generated-values.md): each part hashed,
  so a changed input gives a changed basis, and `digest/1` names it. With a declared path, the
  digest is the generation store's key (`Projections.Generations`).
  """

  alias Projections.{CanonicalJSON, Contract, Words}

  @typedoc "A basis: each part's name and its hash, or the part itself when it is kept verbatim."
  @type t :: %{String.t() => String.t()}

  @doc """
  A basis from what a value was generated from: each part hashed (a string as its UTF-8 bytes,
  anything else as its canonical JSON), except the parts named in `verbatim:` (default `["model"]`),
  kept as written so a change can say which model replaced which. Put in the source the model read,
  the prompt (with its examples and parameters) and, when a model change should count, the pinned
  model ID; never seeds, timestamps or credentials.
  """
  @spec new(map(), keyword()) :: t()
  def new(parts, options \\ []) do
    verbatim = Keyword.get(options, :verbatim, ["model"])
    count = if is_map(parts), do: map_size(parts), else: 0

    unless count in 1..Contract.max_basis_parts() do
      raise ArgumentError,
            Words.say(:basis_part_count, maxBasisParts: Contract.max_basis_parts(), count: count)
    end

    basis = Map.new(parts, fn {name, value} -> part(name, value, verbatim) end)

    if map_size(basis) < count do
      raise ArgumentError,
            "The basis names a part twice, as a string and an atom: #{inspect(Map.keys(parts))}"
    end

    basis
  end

  # A part of the basis: its name, and its value hashed or, for a verbatim part, as it is.
  defp part(name, value, verbatim) do
    name = if is_atom(name), do: Atom.to_string(name), else: name

    unless is_binary(name) and name =~ ~r/\A[A-Za-z][A-Za-z0-9_-]{0,63}\z/ do
      raise ArgumentError, Words.say(:basis_part_name, name: Words.quoted(name))
    end

    cond do
      name not in verbatim ->
        {name, sha256(if is_binary(value), do: value, else: CanonicalJSON.encode!(value))}

      is_binary(value) and value != "" and byte_size(value) <= Contract.max_basis_part_bytes() ->
        {name, value}

      true ->
        raise ArgumentError,
              Words.say(:basis_verbatim_part,
                name: name,
                maxBasisPartBytes: Contract.max_basis_part_bytes()
              )
    end
  end

  @doc "A basis's digest: `sha256:` over its canonical JSON."
  @spec digest(t()) :: String.t()
  def digest(basis), do: sha256(CanonicalJSON.encode!(basis))

  @doc "`sha256:` and the lowercase hex SHA-256 of `text`."
  @spec sha256(binary()) :: String.t()
  def sha256(text), do: "sha256:" <> Base.encode16(:crypto.hash(:sha256, text), case: :lower)
end

defmodule Projections.Generations do
  @moduledoc """
  Earlier generated values, by declared path and basis: the generation store's snapshot for this
  run, so equal inputs give byte-identical text.
  """

  alias Projections.Basis

  defstruct values: %{}

  @type t :: %__MODULE__{values: %{{String.t(), String.t()} => term()}}

  @doc """
  The generation store's snapshot the request names (`generations.file`, JSON Lines of `{path,
  basis, value}`), or an empty one: the first run, `--regenerate`, or a runner that keeps no store.
  Never fails a run over the store: an unreadable snapshot is empty, and a damaged line is skipped,
  its value generated again. A stored value is read back as the extractor held it: each exact number
  as the number it is and each escaped key with one `~` less, so writing it again writes what was
  stored.
  """
  @spec read(Projections.Request.t()) :: t()
  def read(%Projections.Request{json: json}) do
    text =
      with %{"file" => file} when is_binary(file) and file != "" <- json["generations"],
           {:ok, text} <- File.read(file),
           true <- String.valid?(text) do
        text
      else
        _ -> ""
      end

    values =
      for line <- String.split(text, "\n"),
          String.trim(line) != "",
          {:ok, %{"path" => path, "basis" => basis, "value" => value}} <- [
            Projections.JSON.decode(line)
          ],
          is_binary(path) and is_binary(basis),
          into: %{},
          # As the extractor wrote it: the store holds what Request.write/3 wrote ("Reserved forms").
          do: {{path, basis}, Projections.ExactNumbers.decoded(value)}

    %__MODULE__{values: values}
  end

  @doc "The stored value for a declaration's `path` (its pattern, `*` segments and all) and `basis`, or nil."
  @spec get(t(), String.t(), Basis.t()) :: term()
  def get(%__MODULE__{values: values}, path, basis),
    do: Map.get(values, {path, Basis.digest(basis)})

  @doc "The stored value for `path` and `basis` when there is one; otherwise `produce`'s, generated now."
  @spec generate(t(), String.t(), Basis.t(), (-> value)) :: value when value: var
  def generate(%__MODULE__{values: values}, path, basis, produce) do
    case Map.fetch(values, {path, Basis.digest(basis)}) do
      {:ok, value} -> value
      :error -> produce.()
    end
  end
end
