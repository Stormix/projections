defmodule Projections.Diagnostic do
  @moduledoc """
  A located message: a warning an extractor reports (`Projections.Request.warn/2`), or the first
  error a failure found (`Projections.Extractor.fail/2`). Its `message` is required; its `path`
  (relative to the project), `line` and `column` (from 1) and `code` (a tool's, such as `CS0103`)
  are where known.

  Wherever the SDK takes a diagnostic it also takes a message alone, as a string, or a map with
  those fields under string or atom keys.
  """

  alias Projections.Words

  defstruct [:message, :path, :line, :column, :code]

  @type t :: %__MODULE__{
          message: String.t(),
          path: String.t() | nil,
          line: pos_integer() | nil,
          column: pos_integer() | nil,
          code: String.t() | nil
        }

  @fields [:message, :path, :line, :column, :code]

  @doc """
  `given` (a diagnostic, a message, or a map of its fields) as a diagnostic, checked: raises
  `ArgumentError`, in the words every SDK uses, when it has no message or a field of another type.
  `label` names it in that error (`A warning`, `The first error`).
  """
  @spec new(t() | String.t() | map() | keyword(), String.t()) :: t()
  def new(given, label \\ "A diagnostic")
  def new(message, label) when is_binary(message), do: new(%{"message" => message}, label)
  def new(%__MODULE__{} = diagnostic, label), do: new(Map.from_struct(diagnostic), label)

  def new(fields, label) when is_list(fields) do
    if Keyword.keyword?(fields), do: new(Map.new(fields), label), else: not_object(fields, label)
  end

  def new(fields, label) when is_map(fields) do
    value = fn name -> Map.get(fields, Atom.to_string(name), Map.get(fields, name)) end
    message = value.(:message)

    unless is_binary(message) and String.trim(message) != "" do
      raise ArgumentError,
            Words.say(:diagnostic_needs_message, label: label, message: Words.quoted(message))
    end

    for name <- [:path, :code], (field = value.(name)) != nil, not is_binary(field) do
      raise ArgumentError,
            Words.say(:diagnostic_field_not_string,
              label: label,
              field: name,
              value: Words.quoted(field)
            )
    end

    for name <- [:line, :column],
        (field = value.(name)) != nil,
        not (is_integer(field) and field >= 1) do
      raise ArgumentError,
            Words.say(:diagnostic_field_not_positive,
              label: label,
              field: name,
              value: Words.quoted(field)
            )
    end

    struct(__MODULE__, Enum.map(@fields, &{&1, value.(&1)}))
  end

  def new(given, label), do: not_object(given, label)

  defp not_object(given, label),
    do:
      raise(
        ArgumentError,
        Words.say(:diagnostic_not_object, label: label, kind: Words.described(given))
      )

  @doc """
  The diagnostic as the protocol writes it: a JSON object of the fields it has.
  """
  @spec to_json(t()) :: map()
  def to_json(%__MODULE__{} = diagnostic) do
    for name <- @fields,
        (field = Map.fetch!(diagnostic, name)) != nil,
        into: %{},
        do: {Atom.to_string(name), field}
  end

  @doc """
  The diagnostic on one line: `src/app.ex:12:5 E1: message`, as much of its location and code as it has.
  """
  @spec text(t()) :: String.t()
  def text(%__MODULE__{message: message, path: path, line: line, column: column, code: code}) do
    location =
      if path do
        [path, line, line && column] |> Enum.reject(&is_nil/1) |> Enum.join(":")
      end

    case {location, code} do
      {nil, nil} -> message
      {nil, code} -> "#{code}: #{message}"
      {location, nil} -> "#{location}: #{message}"
      {location, code} -> "#{location} #{code}: #{message}"
    end
  end
end
