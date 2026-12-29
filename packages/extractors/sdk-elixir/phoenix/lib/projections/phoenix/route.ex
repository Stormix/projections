defmodule Projections.Phoenix.Route do
  @moduledoc """
  One route a router declares, joined with its scopes:

    * `target`: what it reaches, `:controller` (a controller, or any plug, and its action), `:live`
      (a LiveView and its live action) or `:forward` (a plug every request under the path is
      forwarded to);
    * `verb`: `GET`, `POST`, …, or `ANY` for `match :*` and `forward`;
    * `path`: its path, joined with its scopes';
    * `module`: the controller, LiveView or plug, joined with its scope's alias;
    * `action`: the action (`:index`) or, for a forward, the plug's options, as written;
    * `name`: the helper name an `as:` gives it, prefixed by its scopes';
    * `pipelines`: the pipelines (by name) and plug modules it goes through, in order;
    * `live_session` and `hosts`: its live session and hosts;
    * `options`: its other options and its scopes' (`private:`, `assigns:`, `log:`, `metadata:`),
      as written;
    * `conditions`: the conditions it is declared under, as written
      (`if Application.compile_env(:shop, :dev_routes)`);
    * `source` and `line`: where it is declared.
  """

  @enforce_keys [:target, :verb, :path, :source, :line]
  defstruct target: :controller,
            verb: nil,
            path: nil,
            module: nil,
            action: nil,
            name: nil,
            pipelines: [],
            live_session: nil,
            hosts: [],
            options: [],
            conditions: [],
            source: nil,
            line: nil

  @typedoc "What a route reaches."
  @type target :: :controller | :live | :forward

  @type t :: %__MODULE__{
          target: target(),
          verb: String.t(),
          path: String.t(),
          module: String.t() | nil,
          action: String.t() | nil,
          name: String.t() | nil,
          pipelines: [String.t()],
          live_session: String.t() | nil,
          hosts: [String.t()],
          options: [String.t()],
          conditions: [String.t()],
          source: String.t(),
          line: pos_integer()
        }
end
