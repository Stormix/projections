# A team's house rules for its OpenAPI document, on top of the built-in `openapi-spec` (experimental): leave out
# internal operations, name the team that owns each operation, and warn about a DELETE anyone may call.

load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    rules = house_rules(
        include_internal = inputs.get("includeInternal", False),
        team_prefix = inputs.get("teamPrefix", "team:"),
    )
    return openapi.defaults(options).after(openapi.OPERATIONS, rules)

def house_rules(include_internal, team_prefix):
    def run(context):
        for operation in context.declarations(kind = "operation"):
            if not include_internal and is_internal(context, operation):
                context.remove(operation["id"])
                continue
            for tag in operation["data"].get("tags", []):
                if tag.startswith(team_prefix):
                    context.attribute(operation["id"], "team", tag.removeprefix(team_prefix))
            if operation["data"]["method"] == "DELETE" and not is_secured(operation):
                context.warn("{} deletes without security".format(operation["label"]), at = operation["id"])

    return stage("acme/house-rules", run)

def is_internal(context, operation):
    return context.object(operation["id"]).get("x-internal") == True or operation["data"]["path"].startswith("/admin")

# An operation's `security` is what it requires, as OpenAPI writes it: a list of alternatives, each a dict of scheme
# names to scopes, where `{}` lets anyone call it; `[]` requires nothing, and `None` means the document declares no
# security at all.
def is_secured(operation):
    security = operation["security"]
    return security != None and len(security) > 0 and {} not in security
