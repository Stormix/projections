package com.githubnext.projections.extractor.conformance;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.StageFailedException;
import com.githubnext.projections.extractor.Summaries;
import com.githubnext.projections.extractor.ToolCommand;
import com.githubnext.projections.extractor.ToolException;
import com.githubnext.projections.extractor.ToolFailedException;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * The Java SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case,
 * {@code {"family", "case"}}, on stdin and writes {@code {"value"}} or {@code {"error"}} on stdout. Every case runs in
 * this process, through the SDK's public API alone: the SDK reads a request from any stream, and its failure report
 * and extraction are values.
 */
public final class Driver {
    /** How many characters of what a failed tool wrote a failures case's {@code quote} keeps. */
    private static final int QUOTED_CHARS = 60;

    private static final Map<String, Function<JsonObject, JsonValue>> FAMILIES = Map.of(
            "protocol", Driver::protocol,
            "scope-globs", Driver::protocol,
            "round-trip", Driver::roundTrip,
            "contract", Driver::contract,
            "failures", Driver::failures,
            "result", ResultFamily::answer,
            "composition", PipelineFamilies::composition,
            "preservation", PipelineFamilies::preservation,
            "well-formed", PipelineFamilies::wellFormed,
            "tokens", TokensFamily::answer);

    private Driver() {}

    /**
     * Answers the case on stdin.
     *
     * @param args none, or {@code --result} to run as a result case's extractor
     * @throws IOException stdin can't be read
     */
    public static void main(String[] args) throws IOException {
        if (args.length == 1 && ResultFamily.ARGUMENT.equals(args[0])) {
            ResultFamily.publishing();
            return;
        }
        JsonObject given = (JsonObject) Json.parse(System.in.readAllBytes());
        String family = given.string("family");
        JsonObject testCase = given.object("case");
        JsonObject answer = new JsonObject();
        Function<JsonObject, JsonValue> run = FAMILIES.get(family);
        if (run == null) {
            answer.with("error", "this driver has no family " + family);
        } else {
            try {
                JsonValue value = run.apply(testCase);
                answer.put("value", value == null ? JsonNull.NULL : value);
            } catch (RuntimeException | AssertionError error) {
                answer.with("error", String.valueOf(error.getMessage()));
            }
        }
        System.out.write(answer.toJson().getBytes(StandardCharsets.UTF_8));
        System.out.flush();
    }

    /**
     * A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
     * failure or extraction run, as an extractor written in Java would.
     */
    private static JsonValue protocol(JsonObject testCase) {
        String text = testCase.containsKey("stdinText") ? testCase.string("stdinText") : testCase.get("stdin").toJson();
        Request request = Request.read(text);
        JsonArray accessors = testCase.array("accessors");
        if (accessors != null) {
            JsonObject values = new JsonObject();
            for (JsonValue name : accessors) {
                String accessor = ((JsonString) name).value();
                values.put(accessor, accessor(request, accessor));
            }
            return values;
        }
        JsonArray checked = new JsonArray();
        JsonArray checks = testCase.array("checks");
        for (JsonValue each : checks == null ? new JsonArray() : checks) {
            JsonArray check = (JsonArray) each;
            String name = ((JsonString) check.get(0)).value();
            String argument = ((JsonString) check.get(1)).value();
            boolean answer = switch (name) {
                case "subjectExists" -> request.subjectExists(argument);
                case "subjectMatches" -> request.subjectMatches(argument);
                default -> throw new IllegalStateException("no check " + name);
            };
            checked.add(JsonBoolean.of(answer));
        }
        warnings(request, testCase);
        JsonArray fail = testCase.array("fail");
        if (fail != null) {
            return request.failureReport(failure(fail));
        }
        JsonObject result = testCase.object("result");
        if (result == null) {
            return checked;
        }
        JsonObject built = result.deepCopy();
        Native.build(request, built);
        Extraction extraction = request.finish(Extraction.of(built));
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        request.write(extraction, output);
        return Json.parse(output.toByteArray());
    }

    /** A case's accessor, by its TypeScript name. */
    private static JsonValue accessor(Request request, String name) {
        return switch (name) {
            case "project" -> string(request.project());
            case "repositoryRoot" -> string(request.repositoryRoot());
            case "root" -> string(request.root());
            case "checkout" -> string(request.checkout());
            case "cacheDirectory" -> string(request.cacheDirectory());
            case "id" -> string(request.id());
            case "definition" -> request.definition().deepCopy();
            case "inputs" -> request.inputs().deepCopy();
            case "trusted" -> JsonBoolean.of(request.trusted());
            default -> throw new IllegalStateException("no accessor " + name);
        };
    }

    private static JsonValue string(String value) {
        return value == null ? JsonNull.NULL : JsonString.of(value);
    }

    private static void warnings(Request request, JsonObject testCase) {
        JsonArray warnings = testCase.array("warnings");
        for (JsonValue warning : warnings == null ? new JsonArray() : warnings) {
            request.warn(Diagnostic.fromJson(warning));
        }
    }

    private static ExtractorFailedException failure(JsonArray fail) {
        String summary = ((JsonString) fail.get(0)).value();
        return fail.size() > 1 ? Extractor.fail(summary, Diagnostic.fromJson(fail.get(1))) : Extractor.fail(summary);
    }

    /** A round-trip case: a request or an extraction read into the SDK's types and written again. */
    private static JsonValue roundTrip(JsonObject testCase) {
        JsonValue value = testCase.get("value");
        if ("request".equals(testCase.string("message"))) {
            return Json.parse(Request.read(value.toJson()).message().toString());
        }
        return Json.parse(Extraction.of((JsonObject) Json.parse(value.toJson())).toString());
    }

    /** A contract case: the value the SDK uses for the constant the case names. */
    private static JsonValue contract(JsonObject testCase) {
        String name = testCase.string("name");
        String constant = name.replaceAll("([a-z0-9])([A-Z])", "$1_$2").toUpperCase(java.util.Locale.ROOT);
        try {
            Object value = Contract.class.getField(constant).get(null);
            return value instanceof Integer number ? JsonNumber.of(number) : JsonString.of((String) value);
        } catch (ReflectiveOperationException missing) {
            throw new IllegalStateException("The SDK has no constant " + constant, missing);
        }
    }

    /**
     * A failures case: an extractor run as {@link Extractor#run(Extractor.Extract)} runs one, on the case's request,
     * that warns and then fails as the case says, or throws its exception, each message's the one around the next's.
     * Its answer is the failure report it wrote on stdout, its exit status and what it wrote to stderr.
     */
    private static JsonValue failures(JsonObject testCase) {
        ByteArrayOutputStream stdout = new ByteArrayOutputStream();
        ByteArrayOutputStream stderr = new ByteArrayOutputStream();
        Summaries summaries = "messages".equals(testCase.string("summaries")) ? Summaries.MESSAGES : Summaries.SDK;
        int exit = Extractor.run(
                request -> {
                    warnings(request, testCase);
                    JsonArray fail = testCase.array("fail");
                    if (fail != null) {
                        throw failure(fail);
                    }
                    JsonArray tools = testCase.array("tools");
                    if (tools != null) {
                        throw wrapped(request, testCase, tools);
                    }
                    JsonArray messages = testCase.array("raise");
                    RuntimeException raised = null;
                    for (int index = messages.size() - 1; index >= 0; index--) {
                        raised = new IllegalStateException(((JsonString) messages.get(index)).value(), raised);
                    }
                    throw raised;
                },
                new ByteArrayInputStream(testCase.get("stdin").toJson().getBytes(StandardCharsets.UTF_8)),
                stdout,
                new PrintStream(stderr, true, StandardCharsets.UTF_8),
                summaries);
        return new JsonObject()
                .with("exit", JsonNumber.of(exit))
                .with("report", Json.parse(stdout.toByteArray()))
                .with("stderr", stderr.toString(StandardCharsets.UTF_8));
    }

    /** The exception a failures case's tool ends with, run as an extractor runs one, for its purpose. */
    private static ToolException toolError(Request request, JsonObject tool) {
        List<String> command = new ArrayList<>();
        JsonArray argv = tool.array("command");
        if (argv != null) {
            argv.forEach(word -> command.add(((JsonString) word).value()));
        } else {
            // Java runs no command line itself, nor an argument list through a shell: sh -c runs one.
            command.addAll(List.of("sh", "-c", tool.string("shell")));
        }
        ToolCommand run = new ToolCommand(command.get(0), command.subList(1, command.size())).purpose(tool.string("purpose"));
        if (tool.get("maxStdout") instanceof JsonNumber most) {
            run.maxStdout((int) most.longValue());
        }
        try {
            request.run(run);
        } catch (ToolException failed) {
            return failed;
        }
        throw new IllegalStateException("the tool " + tool.toJson() + " succeeded");
    }

    /** A failures case's tools' exception, through each of its {@code wrap} in turn. */
    private static RuntimeException wrapped(Request request, JsonObject testCase, JsonArray tools) {
        List<ToolException> errors = new ArrayList<>();
        tools.forEach(tool -> errors.add(toolError(request, (JsonObject) tool)));
        RuntimeException error = errors.get(0);
        JsonArray wraps = testCase.array("wrap");
        for (JsonValue each : wraps == null ? new JsonArray() : wraps) {
            JsonObject wrap = (JsonObject) each;
            String stage = wrap.string("stage");
            if (wrap.containsKey("aggregate")) {
                throw new IllegalStateException("Java has no error that holds several, which gaps.json declares");
            } else if (stage != null) {
                RuntimeException raised = error;
                try {
                    new Pipeline<Object>(new Stage<>(stage, context -> {
                                throw raised;
                            }))
                            .run(new Object());
                } catch (StageFailedException failed) {
                    error = failed;
                }
            } else {
                error = raisedAround(wrap, error, errors.get(0));
            }
        }
        return error;
    }

    /**
     * {@code error} as a {@code cause}, {@code same}, {@code dashed}, {@code repeat}, {@code quote} or {@code embed}
     * wrap raises it; a quote is of what the first tool, {@code tool}, wrote, wherever its exception now is.
     */
    private static RuntimeException raisedAround(JsonObject wrap, RuntimeException error, ToolException tool) {
        if (wrap.containsKey("cause")) {
            return new IllegalStateException(wrap.string("cause"), error);
        } else if (wrap.containsKey("dashed")) {
            return new IllegalStateException(wrap.string("dashed") + " - " + error.getMessage(), error);
        } else if (wrap.containsKey("same")) {
            return new IllegalStateException(error.getMessage(), error);
        } else if (wrap.containsKey("repeat")) {
            return new IllegalStateException(wrap.string("repeat") + ": " + error.getMessage(), error);
        } else if (wrap.containsKey("quote")) {
            if (!(tool instanceof ToolFailedException failed)) {
                throw new IllegalStateException("a quoted tool didn't fail");
            }
            String wrote = new String(failed.stderr(), StandardCharsets.UTF_8);
            String quoted = wrote.substring(0, Math.min(wrote.length(), QUOTED_CHARS));
            return new IllegalStateException(wrap.string("quote") + ": " + quoted, error);
        } else {
            return new IllegalStateException(wrap.string("embed") + " (" + error.getMessage() + ")", error);
        }
    }
}
