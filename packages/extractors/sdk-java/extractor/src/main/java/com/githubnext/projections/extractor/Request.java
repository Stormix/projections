package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.schema.Repository;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.util.Set;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

/**
 * The extractor request the runner sent, and what the extractor reports beside its extraction: the projection's
 * definition and inputs, the examined revision's directory and files, the subject's anchors, warnings, and tools run in
 * the runner's supervision. {@link Extractor#run(Extractor.Extract)} reads it on stdin and gives it to the extractor.
 */
public final class Request {
    private final com.githubnext.projections.extractor.schema.Request message;
    private final List<Diagnostic> warnings = new ArrayList<>();
    private final Subject subject = new Subject();
    /** Where warnings are written: {@code Extractor.run}'s stderr, or this process's when the request is used alone. */
    private PrintStream log = System.err;
    private List<String> listing;
    private Set<String> revisionFiles;
    private final GitTree.Opening gitTree = new GitTree.Opening();

    private Request(com.githubnext.projections.extractor.schema.Request message) {
        this.message = message;
    }

    /**
     * The extractor request on stdin, checked: one this SDK speaks.
     *
     * @return the request
     * @throws IllegalStateException there is no request on stdin (it is a terminal)
     * @throws IllegalArgumentException the request isn't JSON or a JSON object, or speaks another protocol version
     */
    public static Request readStdin() {
        if (RequestReader.interactive()) {
            throw new IllegalStateException(Messages.NO_REQUEST);
        }
        return read(System.in);
    }

    /**
     * The extractor request in {@code input}, checked as {@link #readStdin()} checks it.
     *
     * @param input the request's JSON
     * @return the request
     * @throws IllegalArgumentException the request is too large, isn't JSON or a JSON object, or speaks another
     *     protocol version
     */
    public static Request read(InputStream input) {
        return new Request(RequestReader.message(RequestReader.bounded(input)));
    }

    /**
     * The extractor request {@code json}, checked as {@link #readStdin()} checks it.
     *
     * @param json the request's JSON
     * @return the request
     * @throws IllegalArgumentException the request isn't JSON or a JSON object, or speaks another protocol version
     */
    public static Request read(String json) {
        return new Request(RequestReader.message(json.getBytes(StandardCharsets.UTF_8)));
    }

    /**
     * The request as the protocol's types read it: every field the runner sent, typed, the ones this SDK doesn't model
     * included in its JSON.
     *
     * @return the request's message
     */
    public com.githubnext.projections.extractor.schema.Request message() {
        return message;
    }

    // The accessors.

    private Repository repository() {
        Repository repository = message.repository();
        return repository == null ? new Repository() : repository;
    }

    /**
     * The definition's project, relative to the repository's root and {@code /}-separated.
     *
     * @return the project; {@code ""} for the root
     */
    public String project() {
        String project = repository().project();
        return project == null ? "" : project;
    }

    /**
     * The examined revision's root directory ({@code repository.root}).
     *
     * @return the directory
     * @throws IllegalStateException the request has none, as when the runner gives the revision as Git objects
     */
    public String repositoryRoot() {
        String root = repository().root();
        if (root == null || root.isEmpty()) {
            throw new IllegalStateException(Messages.NO_ROOT);
        }
        return root;
    }

    /**
     * The project's directory in the examined revision: read its files here, and give evidence relative to it.
     *
     * @return the directory
     * @throws IllegalStateException the request has no {@code repository.root}
     */
    public String root() {
        return within(repositoryRoot(), project());
    }

    /**
     * The project's directory where its dependencies (a Maven or Gradle build's, {@code node_modules}) are installed.
     *
     * @return the directory, or null when there is none
     */
    public String checkout() {
        String checkout = repository().checkout();
        return checkout == null || checkout.isEmpty() ? null : within(checkout, project());
    }

    /**
     * The custom extractor's own cache directory for its projection, kept across runs and revisions for what it builds
     * and downloads, never its extractions.
     *
     * @return the directory, or null for a built-in and under container isolation
     */
    public String cacheDirectory() {
        String directory = message.cache() == null ? null : message.cache().directory();
        return directory == null || directory.isEmpty() ? null : directory;
    }

    /**
     * The projection's ID.
     *
     * @return the ID
     */
    public String id() {
        return message.projection() == null ? null : message.projection().id();
    }

    /**
     * The projection's definition, as JSON.
     *
     * @return the definition
     */
    public JsonObject definition() {
        JsonObject definition = message.projection() == null ? null : message.projection().definition();
        return definition == null ? new JsonObject() : definition;
    }

    /**
     * The definition's {@code inputs}.
     *
     * @return the inputs, or an empty object when it has none
     */
    public JsonObject inputs() {
        JsonObject inputs = definition().object("inputs");
        return inputs == null ? new JsonObject() : inputs;
    }

    /**
     * Whether the run is trusted ({@code --trust}).
     *
     * @return whether it is
     */
    public boolean trusted() {
        return message.capabilities() != null && Boolean.TRUE.equals(message.capabilities().trusted());
    }

    /** {@code project}'s directory under {@code directory}, with the platform's separator unless it ends with one. */
    private static String within(String directory, String project) {
        if (project.isEmpty()) {
            return directory;
        }
        boolean separated = directory.endsWith("/") || (File.separatorChar == '\\' && directory.endsWith("\\"));
        String joined = project.replace('/', File.separatorChar);
        return separated ? directory + joined : directory + File.separatorChar + joined;
    }

    // The revision's files.

    /**
     * The project's files in the examined revision: project-relative, {@code /}-separated and in byte order, only those
     * in {@code repository.scope} when it declares one. They are the revision's own files, what Git lists for it (a
     * commit's tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
     * definition declares ({@code repository.buildOutputs}), even where Git ignores it. The runner lists them before
     * any prepare step runs, so installed dependencies and generated files are never among them, though they stay on
     * disk to read by path. List the revision's files with this rather than walking {@link #root()} or running
     * {@code git ls-files} yourself, which fails in a copy.
     *
     * @return the files
     */
    public List<String> files() {
        // Listed from the repository's root, so a revision from before a nested project existed has no files in it.
        List<String> names = new ArrayList<>(own());
        List<String> outputs = repository().buildOutputs();
        if (outputs != null) {
            names.addAll(outputs);
        }
        String prefix = project().isEmpty() ? "" : project() + "/";
        TreeSet<String> files = new TreeSet<>(ByteOrder.COMPARATOR);
        for (String path : names) {
            if (path.startsWith(prefix) && inScope(path)) {
                files.add(path.substring(prefix.length()));
            }
        }
        return List.copyOf(files);
    }

    private List<String> listing() {
        if (listing == null) {
            listing = files();
        }
        return listing;
    }

    /** Whether a repository-relative {@code path} is within the declared scope, when there is one. */
    private boolean inScope(String path) {
        return Subject.inScope(repository().scope(), path);
    }

    /** The revision's own files: the runner's listing, else the commit's tree, a copy walked or what Git lists. */
    private List<String> own() {
        Repository repository = repository();
        if (repository.files() != null && repository.files().file() != null) {
            return RevisionFiles.listed(repository.files().file());
        } else if (repository.git() != null) {
            return gitTree.of(repository.git()).files();
        } else if ("materialized".equals(repository.mode())) {
            return RevisionFiles.walked(Path.of(repositoryRoot()));
        } else {
            return RevisionFiles.gitListed(repositoryRoot());
        }
    }

    // Paths and reading files.

    /**
     * {@code relative}, a path in the project, as a repository-relative {@code /}-separated path: {@code ..} may leave
     * the project, but never the repository.
     *
     * @param relative the path, relative to the project
     * @return the repository-relative path
     * @throws ExtractorInputException the path leaves the repository
     */
    public String repositoryPath(String relative) throws ExtractorInputException {
        return RepositoryPaths.join(project(), relative);
    }

    /**
     * Where {@code relative}, a path in the project, is on disk: in the revision's directory, reached through
     * directories alone, never a symlink, and existing. Use it for a directory to run a tool in; read files with
     * {@link #readBytes} or {@link #readText}.
     *
     * @param relative the path, relative to the project
     * @return the path on disk
     * @throws ExtractorInputException the path leaves the repository, traverses a symlink, or doesn't exist
     */
    public Path resolvePath(String relative) throws ExtractorInputException {
        return resolvePath(relative, false);
    }

    /**
     * Where {@code relative}, a path in the project, is on disk, as {@link #resolvePath(String)} finds it, existing
     * unless {@code allowMissing}.
     *
     * @param relative the path, relative to the project
     * @param allowMissing whether the path may not exist
     * @return the path on disk
     * @throws ExtractorInputException the path leaves the repository, traverses a symlink, or doesn't exist
     */
    public Path resolvePath(String relative, boolean allowMissing) throws ExtractorInputException {
        return RepositoryPaths.resolve(RequestPaths.revisionRoot(repositoryRoot()), repositoryPath(relative), false, allowMissing);
    }

    /**
     * The bytes of {@code relative}, a file of the revision (a path in the project), at most
     * {@link RepositoryPaths#MAX_READ_BYTES}. It is never read through a symlink, and only when it is one of the
     * revision's own files: within the declared scope, and among its files (a file Git ignores in a checkout isn't one).
     * A commit the runner gives as Git objects ({@code repository.mode} {@code git-objects}), with nothing on disk, is
     * read from them with {@code git}: a symbolic link is listed but never read, and a submodule isn't a file.
     *
     * @param relative the path, relative to the project
     * @return its bytes
     * @throws ExtractorInputException the path is refused, saying why
     * @throws IOException the file can't be read, or is too large
     */
    public byte[] readBytes(String relative) throws IOException {
        return readBytes(relative, RepositoryPaths.MAX_READ_BYTES);
    }

    /**
     * The bytes of {@code relative}, a file of the revision, at most {@code maxBytes}, read as {@link #readBytes(String)}
     * reads it.
     *
     * @param relative the path, relative to the project
     * @param maxBytes the most it may hold
     * @return its bytes
     * @throws ExtractorInputException the path is refused, saying why
     * @throws IOException the file can't be read, or holds more than {@code maxBytes}
     */
    public byte[] readBytes(String relative, int maxBytes) throws IOException {
        String normalized = RequestPaths.inScope(repositoryPath(relative), relative, repository().scope());
        if (repository().git() != null) {
            // Git objects, with nothing on disk: a symlink is refused when it is read.
            requireRevisionFile(normalized, relative);
            return gitTree.of(repository().git()).read(normalized, maxBytes);
        }
        Path root = RequestPaths.revisionRoot(repositoryRoot());
        Path copy = RequestPaths.linkFreeRoot(repository().linkFree());
        RequestPaths.refuseLinks(root, copy, normalized);
        requireRevisionFile(normalized, relative);
        return RequestPaths.read(root, copy, normalized, maxBytes);
    }

    /** Refuses {@code normalized} ({@code relative}, as the extractor gave it) unless it is one of the revision's files. */
    private void requireRevisionFile(String normalized, String relative) throws ExtractorInputException {
        if (!revisionFiles().contains(normalized)) {
            throw new ExtractorInputException(
                    normalized + " is not a file of the examined revision (it doesn't exist, or Git ignores it)", relative);
        }
    }

    /**
     * {@code relative}, a UTF-8 file of the revision (a path in the project), read as {@link #readBytes(String)} reads
     * it. A leading byte order mark is kept.
     *
     * @param relative the path, relative to the project
     * @return its text
     * @throws ExtractorInputException the path is refused, saying why
     * @throws IOException the file can't be read, is too large, or isn't UTF-8
     */
    public String readText(String relative) throws IOException {
        byte[] bytes = readBytes(relative);
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException notUtf8) {
            throw new IOException("Cannot read UTF-8 extractor input " + relative, notUtf8);
        }
    }

    /** The revision's own files, repository-relative, with the build outputs the definition declares. */
    private Set<String> revisionFiles() throws ExtractorInputException {
        if (revisionFiles == null) {
            revisionFiles = RevisionFiles.withOutputs(own(), repository().buildOutputs());
        }
        return revisionFiles;
    }

    // The subject's anchors.

    /**
     * Whether {@code path}, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema
     * file), is one of the project's {@link #files()} or a folder holding some. One that isn't is a missing input when no
     * anchor exists, and {@link #finish} reports the subject's {@code presence}: {@code absent} when no anchor checked
     * exists (the extraction must then have no items), else {@code present}. Don't check inputs whose absence leaves the
     * subject in place this way.
     *
     * @param path the anchor, relative to the project
     * @return whether it exists
     * @throws IllegalArgumentException the anchor is blank, outside the project, or outside the declared scope
     */
    public boolean subjectExists(String path) {
        String name = Subject.anchorName(path, false);
        checkAnchorScope(name);
        boolean exists = name.isEmpty() || listing().stream().anyMatch(file -> file.equals(name) || file.startsWith(name + "/"));
        subject.record(name, exists);
        return exists;
    }

    /**
     * {@link #subjectExists} for a glob anchor: whether {@code pattern} ({@code *} within a folder, {@code **} across
     * folders, {@code ?} one character) matches one of the project's {@link #files()}. One that matches none is a
     * missing input when no anchor exists. A literal outside the declared scope is an error, as for
     * {@link #subjectExists}; a pattern with a wildcard is matched within the listed scope.
     *
     * @param pattern the glob, relative to the project
     * @return whether it matches a file
     * @throws IllegalArgumentException the anchor is blank, outside the project, or a literal outside the declared scope
     */
    public boolean subjectMatches(String pattern) {
        String name = Subject.anchorName(pattern, true);
        if (name.indexOf('*') < 0 && name.indexOf('?') < 0) {
            checkAnchorScope(name);
        }
        AnchorGlob expression = Subject.glob(name);
        boolean matches = listing().stream().anyMatch(expression::matches);
        subject.record(name, matches);
        return matches;
    }

    private void checkAnchorScope(String name) {
        String repositoryPath = project().isEmpty() ? name : project() + "/" + name;
        if (!name.isEmpty()) {
            Subject.requireInScope(repositoryPath, repository().scope(), repository().declaredScope());
        }
    }

    // Warnings, the extraction and failures.

    /**
     * The warnings {@link #warn} reported, at most {@link Contract#MAX_WARNINGS}.
     *
     * @return the warnings
     */
    public List<Diagnostic> warnings() {
        return Collections.unmodifiableList(warnings);
    }

    /** Writes this request's warnings to {@code stderr}, the stream its run writes its errors to. */
    void logTo(PrintStream stderr) {
        log = stderr;
    }

    /**
     * Reports {@code warning} about the examined revision without failing: the extraction is written with it among its
     * {@code warnings}, which the runner records with the saved extraction's limitations; it is also written to stderr.
     * At most {@link Contract#MAX_WARNINGS} are kept.
     *
     * @param warning the warning
     * @throws IllegalArgumentException it has no message, or a position below 1
     */
    public void warn(Diagnostic warning) {
        Diagnostic checkedWarning = warning.checked("A warning");
        log.println("warning: " + checkedWarning);
        if (warnings.size() < Contract.MAX_WARNINGS) {
            warnings.add(checkedWarning);
        }
    }

    /**
     * Reports a warning of {@code message} alone, as {@link #warn(Diagnostic)} does.
     *
     * @param message what happened
     */
    public void warn(String message) {
        warn(Diagnostic.of(message));
    }

    /**
     * {@code extraction} ready to write, in place: its {@code protocolVersion}, and its {@code schema} unless it names
     * one ({@link Contract#DEFAULT_SCHEMA}); its entities and relationships, listed or keyed by ID, listed in order of
     * ID (UTF-16 code units, the Engine's order), each checked for its basic shape (an ID, unique across both; an
     * entity's kind and label; a relationship's kind, from and to); its null optional fields left out; and what the
     * extractor found of its subject: the anchors it lacks added to {@code missingInputs} when none exists or the
     * extraction reports itself {@code absent}, and, when it checked any and
     * the extraction doesn't report {@code presence} itself, {@code presence} ({@code absent} when none exists, which
     * fails if there are items, else {@code present}). The runner checks the rest.
     *
     * @param extraction the extraction
     * @return the extraction
     * @throws IllegalArgumentException it isn't a well-formed extraction
     * @throws IllegalStateException the subject is absent, but the extraction has items
     */
    public Extraction finish(Extraction extraction) {
        Normalization.normalize(extraction);
        JsonObject document = extraction.json();
        subject.report(extraction.json());
        return extraction;
    }

    /**
     * Writes {@code extraction} to {@code output} as the protocol's JSON, with the warnings {@link #warn} reported
     * beside it (the runner takes them off before reading it). Call {@link #finish} first; the entry point does both.
     * In its items' {@code data} and its {@code metadata}, each number past JavaScript's safe-integer range is written as
     * an exact number, {@code {"exactNumber": "<text>"}} ({@link JsonNumber#exactText()}), and a real object that looks
     * like one is escaped with {@code ~} ("Exact numbers" and "Reserved forms" in the extractions contract). The
     * extraction itself is unchanged.
     *
     * @param extraction the extraction
     * @param output where to write it
     */
    public void write(Extraction extraction, OutputStream output) {
        JsonObject document = ExactNumbers.written(extraction.json());
        if (!warnings.isEmpty()) {
            document.put("warnings", Output.diagnostics(warnings));
        }
        Output.writeJson(document, output);
    }

    /**
     * The failure report for {@code failure}, with the warnings reported so far:
     * {@code {"protocolVersion": 0, "failure": {"summary", "first"}, "warnings"}}.
     *
     * @param failure the failure
     * @return the report
     */
    public JsonObject failureReport(ExtractorFailedException failure) {
        return Output.report(failure, warnings);
    }

    // Tokens.

    /**
     * Estimates how many tokens a language model counts in {@code text}, with the estimator version and family the
     * definition's {@code tokens} names. The version is never implicit, so an extraction's estimates are the same in
     * every release.
     *
     * @param text the text
     * @return the estimate
     * @throws IllegalStateException the definition names no token estimator
     * @throws IllegalArgumentException the version or family is unknown
     */
    public TokenEstimate estimateTokens(String text) {
        return RequestTokens.estimate(definition(), text, null);
    }

    /**
     * Estimates how many tokens {@code family}'s models count in {@code text}, with the estimator version the
     * definition's {@code tokens} names.
     *
     * @param text the text
     * @param family the model family, in place of the definition's
     * @return the estimate
     * @throws IllegalStateException the definition names no token estimator
     * @throws IllegalArgumentException the version or family is unknown
     */
    public TokenEstimate estimateTokens(String text, String family) {
        return RequestTokens.estimate(definition(), text, family);
    }

    // Tools.

    /**
     * The most a tool may write to stdout: what the extractor itself may write, the definition's
     * {@code execution.maxOutputBytes} ({@link Contract#DEFAULT_STDOUT} unless it says otherwise, never more than
     * {@link Contract#MAX_STDOUT}).
     *
     * @return the bytes
     */
    public int maxToolOutput() {
        return ToolEnvironment.maxOutput(definition());
    }

    /**
     * The names of the environment variables the definition grants its tools ({@code execution.environment}).
     *
     * @return the names
     * @throws IllegalStateException {@code execution.environment} isn't an array of strings
     */
    public List<String> grantedVariables() {
        return ToolEnvironment.granted(definition());
    }

    /**
     * Fails unless the run is trusted ({@code --trust}): call it immediately before running ecosystem tools or
     * repository code. {@link #run(ToolCommand)} calls it unless told the tool needs no trust.
     *
     * @throws IllegalStateException the run isn't trusted
     */
    public void requireTrust() {
        if (!trusted()) {
            String id = definition().string("id");
            throw new IllegalStateException(
                    (id == null ? "Extractor" : id) + " executes ecosystem tools or repository code; review it and pass --trust.");
        }
    }

    /**
     * The environment a tool runs with: the base one (a UTF-8 locale, UTC, and {@code PATH}, {@code SystemRoot}, the
     * temporary directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and
     * user folder stand-ins) plus each of {@code names} this process has, all with this process's values.
     *
     * @param names the variables to add
     * @return the environment
     */
    public Map<String, String> toolEnvironment(Collection<String> names) {
        return ToolEnvironment.of(names);
    }

    /**
     * Runs {@code command} in the runner's supervision, after checking trust: in the project's directory unless it
     * names another, with {@link #toolEnvironment} of the {@link #grantedVariables()} and its own variables over them,
     * and stdout bounded by {@link #maxToolOutput()}.
     *
     * @param command the command
     * @return its stdout, and the end of its stderr
     * @throws IllegalStateException the run isn't trusted, or the definition's grants are malformed
     * @throws ToolNotStartedException the tool didn't start
     * @throws ToolFailedException the tool exited with a status other than 0
     * @throws ToolOutputTooLargeException the tool wrote more to stdout than the extraction may read
     * @throws ToolException the tool's stdout isn't UTF-8
     */
    public ToolOutput run(ToolCommand command) {
        return run(command, true);
    }

    /**
     * Runs {@code command} as {@link #run(ToolCommand)} does, checking trust only when {@code requireTrust} says to:
     * pass false for a tool that runs no repository code.
     *
     * @param command the command
     * @param requireTrust whether the tool needs {@code --trust}
     * @return its stdout, and the end of its stderr
     */
    public ToolOutput run(ToolCommand command, boolean requireTrust) {
        if (requireTrust) {
            requireTrust();
        }
        Map<String, String> environment = toolEnvironment(grantedVariables());
        environment.putAll(command.environment());
        int extraction = maxToolOutput();
        // The command's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        boolean capped = command.maxStdout() != null && command.maxStdout() < extraction;
        int limit = capped ? command.maxStdout() : extraction;
        Integer extractionLimit = capped ? extraction : null;
        Path directory = command.workingDirectory() != null ? command.workingDirectory() : Path.of(root());
        return command.purposed(() -> ToolRunner.run(
                command.tool(), command.arguments(), directory, command.stdinBytes(), environment, limit, extractionLimit));
    }

    /**
     * Runs {@code tool} with {@code arguments} as {@link #run(ToolCommand)} does, after checking trust.
     *
     * @param tool the program
     * @param arguments its arguments
     * @return its stdout, and the end of its stderr
     */
    public ToolOutput run(String tool, String... arguments) {
        return run(new ToolCommand(tool, arguments));
    }
}
