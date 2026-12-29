defmodule Projections.Phoenix.Names do
  @moduledoc """
  Names as Phoenix derives them: a resource's from its controller (`resource_name/2`), as
  `Phoenix.Naming.resource_name/2` does, and `underscore/1`, as `Macro.underscore/1` writes a name.
  """

  alias Projections.Elixir.Characters

  @doc """
  `MyAppWeb.UserController` to `user`, as `Phoenix.Naming.resource_name/2` names a resource: the
  module's last part without `suffix`, underscored.
  """
  @spec resource_name(String.t(), String.t()) :: String.t()
  def resource_name(module, suffix) do
    last = module |> String.split(".") |> List.last()
    last |> Projections.Phoenix.Syntax.strip_suffix(suffix) |> underscore()
  end

  @doc "`UserProfile` to `user_profile` and `HTTPClient` to `http_client`, as `Macro.underscore/1` writes them."
  @spec underscore(String.t()) :: String.t()
  def underscore(name) do
    chars = String.to_charlist(name)
    # Each character beside the one before it and the one after it, in one pass.
    neighbors = Enum.zip([chars, [nil | chars], Enum.drop(chars, 1) ++ [nil]])

    Enum.reduce(neighbors, "", fn {c, previous, next}, out ->
      if upper?(c) do
        boundary =
          (previous != nil and (lower?(previous) or digit?(previous))) or
            (previous != nil and upper?(previous) and next != nil and lower?(next))

        out = if boundary and not String.ends_with?(out, "_"), do: out <> "_", else: out
        out <> Characters.downcase(c)
      else
        out <> <<c::utf8>>
      end
    end)
  end

  defp upper?(c), do: Characters.uppercase?(c)
  defp lower?(c), do: Characters.lowercase?(c)
  defp digit?(c), do: Characters.ascii_digit?(c)
end
