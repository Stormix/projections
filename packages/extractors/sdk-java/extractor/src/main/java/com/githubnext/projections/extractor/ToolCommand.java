package com.githubnext.projections.extractor;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * A tool to run, without a shell: the program and its arguments, where it runs, what it reads on stdin, its environment
 * and how much it may write to stdout. Run it through the request ({@link Request#run(ToolCommand)}), which checks trust
 * and gives it the base environment and the variables the definition grants, or on its own with {@link #run()}.
 *
 * <pre>{@code
 * ToolOutput output = request.run(new ToolCommand("mvn", "-q", "dependency:list").purpose("Listing the dependencies"));
 * }</pre>
 */
public final class ToolCommand {
    private final String tool;
    private final List<String> arguments;
    private Path workingDirectory;
    private byte[] stdin;
    private final Map<String, String> environment = new LinkedHashMap<>();
    private Integer maxStdout;
    private String purpose;

    /**
     * A command running {@code tool} with {@code arguments}.
     *
     * @param tool the program: a path, or a name found on the tool's {@code PATH}
     * @param arguments its arguments, each passed as is
     */
    public ToolCommand(String tool, String... arguments) {
        this(tool, List.of(arguments));
    }

    /**
     * A command running {@code tool} with {@code arguments}.
     *
     * @param tool the program: a path, or a name found on the tool's {@code PATH}
     * @param arguments its arguments, each passed as is
     */
    public ToolCommand(String tool, List<String> arguments) {
        this.tool = Objects.requireNonNull(tool, "tool");
        this.arguments = List.copyOf(arguments);
    }

    /**
     * The program.
     *
     * @return a path, or a name found on the tool's {@code PATH}
     */
    public String tool() {
        return tool;
    }

    /**
     * The program's arguments.
     *
     * @return the arguments, each passed as is
     */
    public List<String> arguments() {
        return arguments;
    }

    /**
     * The directory the tool runs in: through the request, the project's directory unless this says otherwise; on its
     * own, this process's current directory.
     *
     * @return the directory, or null when not set
     */
    public Path workingDirectory() {
        return workingDirectory;
    }

    /**
     * Runs the tool in {@code directory}.
     *
     * @param directory the directory
     * @return this command
     */
    public ToolCommand workingDirectory(Path directory) {
        this.workingDirectory = directory;
        return this;
    }

    /**
     * Gives the tool {@code text}, as UTF-8, on stdin; nothing unless this or {@link #stdinBytes(byte[])} is set.
     *
     * @param text what it reads
     * @return this command
     */
    public ToolCommand stdin(String text) {
        this.stdin = text == null ? null : text.getBytes(StandardCharsets.UTF_8);
        return this;
    }

    /**
     * Gives the tool {@code bytes} on stdin, as they are: for input the extractor already holds as bytes.
     *
     * @param bytes what it reads
     * @return this command
     */
    public ToolCommand stdinBytes(byte[] bytes) {
        this.stdin = bytes == null ? null : bytes.clone();
        return this;
    }

    /**
     * What the tool reads on stdin.
     *
     * @return the bytes; empty when nothing is set
     */
    public byte[] stdinBytes() {
        return stdin == null ? new byte[0] : stdin.clone();
    }

    /**
     * Sets the environment variable {@code name} for the tool: through the request, over the base environment and the
     * definition's grants; on its own, the tool has exactly the variables set this way.
     *
     * @param name the variable
     * @param value its value
     * @return this command
     */
    public ToolCommand environment(String name, String value) {
        environment.put(Objects.requireNonNull(name, "name"), Objects.requireNonNull(value, "value"));
        return this;
    }

    /**
     * The variables {@link #environment(String, String)} set.
     *
     * @return the variables, by name
     */
    public Map<String, String> environment() {
        return Collections.unmodifiableMap(environment);
    }

    /**
     * Holds the tool's stdout to {@code bytes}: {@link Contract#DEFAULT_STDOUT} unless this says otherwise, never more
     * than {@link Contract#MAX_STDOUT}, and, through the request, never more than its {@link Request#maxToolOutput()}.
     *
     * @param bytes the most it may write
     * @return this command
     */
    public ToolCommand maxStdout(int bytes) {
        this.maxStdout = bytes;
        return this;
    }

    /**
     * The most the tool may write to stdout, as {@link #maxStdout(int)} set it.
     *
     * @return the bytes, or null when not set
     */
    public Integer maxStdout() {
        return maxStdout;
    }

    /**
     * What the extractor is doing by running the tool, in your words: when it fails, the failure's summary leads with
     * it, whichever {@link Summaries} the extractor chose ({@code purpose("Reading the project's packages")} gives
     * {@code Reading the project's packages failed: mvn exited with exit code 1}). The summary is shared beyond the
     * run's log: you are responsible for it holding no tool output and no secret. It is said on one line, its
     * whitespace runs made single spaces; a blank one is none.
     *
     * @param purpose what the extractor is doing
     * @return this command
     */
    public ToolCommand purpose(String purpose) {
        this.purpose = purpose;
        return this;
    }

    /**
     * What the extractor is doing by running the tool, as {@link #purpose(String)} set it.
     *
     * @return the purpose, or null when not set
     */
    public String purpose() {
        return purpose;
    }

    /**
     * Runs the tool as this command says, with exactly its {@link #environment()}, and waits for it to exit.
     *
     * @return its stdout, and the end of its stderr
     * @throws ToolNotStartedException the tool didn't start
     * @throws ToolFailedException the tool exited with a status other than 0
     * @throws ToolOutputTooLargeException the tool wrote more than {@link #maxStdout()} to stdout
     * @throws ToolException the tool's stdout isn't UTF-8
     */
    public ToolOutput run() {
        int limit = maxStdout == null ? Contract.DEFAULT_STDOUT : maxStdout;
        Integer extraction = maxStdout != null && maxStdout < Contract.MAX_STDOUT ? Contract.MAX_STDOUT : null;
        Path directory = workingDirectory == null ? Path.of("").toAbsolutePath() : workingDirectory;
        return purposed(() -> ToolRunner.run(tool, arguments, directory, stdinBytes(), environment, limit, extraction));
    }

    /** What {@code run} returns; a {@link ToolException} it throws says this command's purpose, on one line. */
    ToolOutput purposed(java.util.function.Supplier<ToolOutput> run) {
        try {
            return run.get();
        } catch (ToolException error) {
            String line = oneLine(purpose);
            if (line != null) {
                error.purpose(line);
            }
            throw error;
        }
    }

    /** {@code purpose} on one line, its whitespace runs made single spaces; null when nothing is left. */
    private static String oneLine(String purpose) {
        if (purpose == null) {
            return null;
        }
        String line = String.join(" ", purpose.strip().split("(?U)\\s+"));
        return line.isEmpty() ? null : line;
    }
}
