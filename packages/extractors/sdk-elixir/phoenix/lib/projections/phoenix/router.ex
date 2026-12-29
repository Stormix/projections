defmodule Projections.Phoenix.Router do
  @moduledoc """
  One router module's routes and what they go through: its `routes`
  (`Projections.Phoenix.Route`), `pipelines` (`Projections.Phoenix.Pipeline`), `live_sessions`
  (`Projections.Phoenix.LiveSession`) and the declarations it can't expand, `unresolved`
  (`Projections.Phoenix.Unresolved`), each in the order the router declares them.
  """

  alias Projections.Phoenix.{LiveSession, Pipeline, Route, Unresolved}

  @enforce_keys [:module]
  defstruct module: nil, routes: [], pipelines: [], live_sessions: [], unresolved: []

  @type t :: %__MODULE__{
          module: String.t(),
          routes: [Route.t()],
          pipelines: [Pipeline.t()],
          live_sessions: [LiveSession.t()],
          unresolved: [Unresolved.t()]
        }
end
