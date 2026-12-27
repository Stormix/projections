# The Elixir extractor SDK's public API, for its reference page (tools/scripts/reference-docs/elixir-sdk.mjs): each
# documented module of the compiled SDK (on the code path), its documentation, and its documented functions and macros
# with their specs, as JSON on stdout. Run with `elixir -pa <ebin> tools/scripts/reference-docs/elixir-docs.exs <root>`.
[root] = System.argv()
:ok = Application.load(:githubnext_projections)
{:ok, modules} = :application.get_key(:githubnext_projections, :modules)

text = fn
  %{"en" => doc} -> doc
  _ -> nil
end

line = fn anno -> :erl_anno.line(anno) end

specs = fn module ->
  case Code.Typespec.fetch_specs(module) do
    {:ok, specs} ->
      Map.new(specs, fn {{name, arity}, list} ->
        {{name, arity}, Enum.map(list, &(Code.Typespec.spec_to_quoted(name, &1) |> Macro.to_string()))}
      end)

    :error ->
      %{}
  end
end

documented =
  for module <- Enum.sort(modules),
      {:docs_v1, anno, :elixir, _format, moduledoc, _meta, docs} <- [Code.fetch_docs(module)],
      moduledoc != :hidden,
      source = module.module_info(:compile)[:source] |> List.to_string() |> Path.relative_to(root),
      not String.contains?(source, "/conformance/") do
    module_specs = specs.(module)

    functions =
      for {{kind, name, arity}, function_anno, signature, doc, _meta} <- Enum.sort(docs),
          kind in [:function, :macro],
          doc != :hidden do
        spec = Map.get(module_specs, {name, arity}, [])

        %{
          "name" => "#{name}/#{arity}",
          "line" => line.(function_anno),
          "signature" => if(spec == [], do: "def " <> Enum.join(signature, " "), else: Enum.map_join(spec, "\n", &("@spec " <> &1))),
          "doc" => text.(doc)
        }
      end

    %{"module" => inspect(module), "source" => source, "line" => line.(anno), "doc" => text.(moduledoc), "functions" => functions}
  end

IO.write(Projections.JSON.encode!(documented))
