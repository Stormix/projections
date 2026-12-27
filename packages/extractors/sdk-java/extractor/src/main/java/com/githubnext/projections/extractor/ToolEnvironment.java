package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** The environment a tool {@link Request#run} runs runs with: the base one, and the variables the definition grants. */
final class ToolEnvironment {
    /**
     * The variables every tool's base environment copies from this process when it has them: the search path, the
     * Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner gives
     * every extractor, and on Windows the machine's locations and settings and the stand-ins for the user's data
     * folders it gives one unless the definition grants the real ones; and, offline, the ecosystems' offline variables
     * the runner sets.
     */
    private static final List<String> BASE_VARIABLES = List.of(
            "PATH",
            "SystemRoot",
            "TMPDIR",
            "TMP",
            "TEMP",
            "GOCACHE",
            "GOMODCACHE",
            "CARGO_TARGET_DIR",
            "PROJECTIONS_TOOLCHAIN_CACHES",
            "SystemDrive",
            "windir",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "CommonProgramFiles",
            "CommonProgramFiles(x86)",
            "CommonProgramW6432",
            "ProgramData",
            "ALLUSERSPROFILE",
            "PROCESSOR_ARCHITECTURE",
            "PROCESSOR_ARCHITEW6432",
            "PATHEXT",
            "ComSpec",
            "NUMBER_OF_PROCESSORS",
            "OS",
            "APPDATA",
            "LOCALAPPDATA",
            // Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can.
            "CARGO_NET_OFFLINE",
            "GOPROXY",
            "GONOPROXY",
            "npm_config_offline",
            "YARN_ENABLE_OFFLINE_MODE",
            "COREPACK_ENABLE_NETWORK",
            "PIP_NO_INDEX",
            "UV_OFFLINE",
            "COMPOSER_DISABLE_NETWORK",
            "MAVEN_ARGS",
            "GIT_NO_LAZY_FETCH");

    private ToolEnvironment() {}

    /**
     * The base environment (a UTF-8 locale, UTC, and each of {@link #BASE_VARIABLES} this process has) plus each of
     * {@code names} this process has, all with this process's values, its names in any case on Windows.
     */
    static Map<String, String> of(Collection<String> names) {
        Map<String, String> environment =
                ToolPath.windows() ? new TreeMap<>(String.CASE_INSENSITIVE_ORDER) : new TreeMap<>();
        environment.put("LANG", "C.UTF-8");
        environment.put("LC_ALL", "C.UTF-8");
        environment.put("TZ", "UTC");
        Set<String> wanted = new LinkedHashSet<>(BASE_VARIABLES);
        wanted.addAll(names);
        for (String name : wanted) {
            String value = System.getenv(name);
            if (value != null) {
                environment.put(name, value);
            }
        }
        return environment;
    }

    /** The most a tool may write to stdout: the definition's {@code execution.maxOutputBytes}, bounded. */
    static int maxOutput(JsonObject definition) {
        JsonObject execution = definition.object("execution");
        if (execution != null && execution.get("maxOutputBytes") instanceof JsonNumber bytes && bytes.isLong()
                && bytes.longValue() >= 0) {
            return (int) Math.max(1, Math.min(bytes.longValue(), Contract.MAX_STDOUT));
        }
        return Contract.DEFAULT_STDOUT;
    }

    /** The names of the variables the definition grants its tools ({@code execution.environment}). */
    static List<String> granted(JsonObject definition) {
        JsonObject execution = definition.object("execution");
        JsonValue granted = execution == null ? null : execution.get("environment");
        if (granted == null) {
            return List.of();
        }
        if (!(granted instanceof JsonArray names) || !names.stream().allMatch(name -> name instanceof JsonString)) {
            throw new IllegalStateException("The definition's execution.environment must be an array of variable names");
        }
        return names.stream().map(name -> ((JsonString) name).value()).toList();
    }
}
