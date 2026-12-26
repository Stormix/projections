package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.StageFailedException;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.schema.Extraction;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * The {@code jpa-schema} built-in, built from public parts: the database schema that JPA ({@code javax.persistence} or
 * {@code jakarta.persistence}) and Hibernate annotations on Java and Kotlin entity classes describe, read statically.
 * The sources are parsed by this library's own skimming parser, so extraction needs no JDK, no build and no trust. The
 * mapping follows the JPA specification's defaults as Hibernate applies them; what a running persistence unit adds
 * beyond the annotations (XML mappings, dialect types) is outside it, and the metadata says so.
 *
 * <p>The built-in is {@link #defaults(JpaSchemaOptions)}, a composition of named stages over a {@link JpaDatabase},
 * each made by its factory from the definition's inputs, read once into {@link JpaSchemaOptions}: {@link #STAGE_FILES}
 * ({@link #files}) reads and parses the selected sources, {@link #STAGE_SCHEMA} ({@link #schemaStage}) maps their
 * annotations to tables with the {@link Naming} strategy, and {@link #STAGE_ENTITIES} ({@link #entitiesStage}) draws
 * them. A team's conventions are stages of its own: its own physical naming strategy, as a
 * {@code PhysicalNamingStrategy} of its own applies it, is the schema stage made with a {@link Naming} of its own; a
 * change to the tables mapped is a stage after it. {@link #run} runs a composition as an extractor.
 *
 * <pre>{@code
 * public static void main(String[] args) {
 *     JpaSchema.run(options -> {
 *         // A `PhysicalNamingStrategy` that prefixes every table, on top of the naming `inputs.naming` selects.
 *         Naming naming = options.naming();
 *         Naming prefixed = naming.tables(logical -> "shop_" + naming.table(logical)).named("shop");
 *         return JpaSchema.defaults(options).replace(JpaSchema.STAGE_SCHEMA, JpaSchema.schemaStage(prefixed));
 *     });
 * }
 * }</pre>
 */
public final class JpaSchema {
    /** The built-in's name. */
    public static final String EXTRACTOR = "jpa-schema";

    /** The schema every extraction has. */
    public static final String SCHEMA = "database/v0";

    /** Reads and parses the selected Java and Kotlin sources ({@link #files}). */
    public static final String STAGE_FILES = "jpa-schema/files";

    /**
     * Maps the sources' JPA annotations to tables, columns, keys and enums, with the naming strategy's physical names
     * ({@link #schemaStage}).
     */
    public static final String STAGE_SCHEMA = "jpa-schema/schema";

    /**
     * Draws each table, its columns, keys and indexes, the foreign keys between them and the enums, as entities
     * ({@link #entitiesStage}).
     */
    public static final String STAGE_ENTITIES = "jpa-schema/entities";

    /** What the reader always leaves out, listed in {@code metadata.limitations}. */
    public static final List<String> LIMITATIONS = List.of(
            "Read statically from the annotations in the scanned sources, not from a running persistence unit or a live database: orm.xml and other XML mappings, programmatic configuration and schema migrations are not read.",
            "Physical names follow JPA's defaults or Spring Boot's snake_case naming (inputs.naming); a custom PhysicalNamingStrategy or ImplicitNamingStrategy is not applied.",
            "Column types are the declared Java or Kotlin types; dialect-specific SQL types are not inferred, and databaseType is only a declared columnDefinition.",
            "Field access only: mapping annotations on getters (property access) are not read, and a Kotlin @get: target is ignored.",
            "Not modeled: @SecondaryTable, @OrderColumn and map key columns, @MapsId, @Any, Hibernate @NaturalId and @Check, Bean Validation beyond @NotNull, collections inside an embeddable collection element, and generated constraint names.",
            "Types, superclasses and constants are resolved only among the scanned sources; what they don't declare is listed in metadata.unresolved.",
            "Annotation arguments are evaluated from literals and declared constants, with + on strings and integers and Kotlin templates of constant names; an argument evaluated any other way is listed in metadata.unresolved and JPA's default applies.");

    private JpaSchema() {}

    /** Whether {@code source} may hold a JPA mapping: it names the persistence package. */
    private static boolean mentionsPersistence(String source) {
        return source.contains("javax.persistence") || source.contains("jakarta.persistence");
    }

    /**
     * Whether the extractor scans {@code path} when its inputs don't select sources: a {@code .java} or {@code .kt}
     * file
     * outside test source sets.
     *
     * @param path the file's path, relative to the project
     * @return whether discovery scans it
     */
    public static boolean discovers(String path) {
        return Sources.discovered(path);
    }

    /**
     * Whether a Java or Kotlin source (by its {@code path}'s extension) declares a JPA {@code @Entity} class: what
     * {@code projections explore} proposes this extractor for.
     *
     * @param path the source's path
     * @param source its text
     * @return whether it declares an entity
     */
    public static boolean declaresEntity(String path, String source) {
        if (!source.contains("Entity") || !mentionsPersistence(source)) {
            return false;
        }
        Unit unit;
        try {
            unit = Parser.parse(source, path, path.endsWith(".kt"));
        } catch (Unreadable unparsed) {
            return false;
        }
        // Each declaration with the types enclosing it, whose names its annotations see.
        List<Map.Entry<TypeDeclaration, List<TypeDeclaration>>> pending = new ArrayList<>();
        unit.types().forEach(declaration -> pending.add(Map.entry(declaration, List.of())));
        while (!pending.isEmpty()) {
            Map.Entry<TypeDeclaration, List<TypeDeclaration>> next = pending.remove(pending.size() - 1);
            TypeDeclaration declaration = next.getKey();
            List<TypeDeclaration> outer = next.getValue();
            Jpa.Names names = new Jpa.Names(unit, name -> Jpa.inScope(unit, outer, name));
            if (Jpa.find(names, declaration.annotations(), Jpa.Family.PERSISTENCE, "Entity", false) != null) {
                return true;
            }
            List<TypeDeclaration> scope = new ArrayList<>(outer);
            scope.add(declaration);
            declaration.nested().forEach(nested -> pending.add(Map.entry(nested, List.copyOf(scope))));
        }
        return false;
    }

    /**
     * Parses the sources, given as paths (relative to the project) and contents, in order. A file that doesn't parse
     * fails the extraction when it names the persistence package, and is otherwise skipped: it can only hold enums and
     * constants.
     *
     * @param sources each source's path and text
     * @return the parsed sources, in order
     * @throws ExtractorFailedException a source that names the persistence package doesn't parse
     */
    public static List<Source> parse(List<Map.Entry<String, String>> sources) {
        List<Source> parsed = new ArrayList<>();
        for (Map.Entry<String, String> source : sources) {
            String path = source.getKey();
            try {
                parsed.add(new Source(path, Parser.parse(source.getValue(), path, path.endsWith(".kt"))));
            } catch (Unreadable unparsed) {
                if (mentionsPersistence(source.getValue())) {
                    throw Failures.unparsed(unparsed);
                }
            }
        }
        return parsed;
    }

    /**
     * The physical schema the parsed {@code sources}' JPA mappings describe, with physical names by {@code naming}.
     *
     * @param sources the parsed sources
     * @param naming the physical naming strategy
     * @return the schema
     */
    public static Schema schema(List<Source> sources, Naming naming) {
        return Mapper.map(new Index(sources), naming);
    }

    /**
     * The {@code database/v0} entities and relationships of a mapped {@code schema}, whose spans are in
     * {@code sources}.
     *
     * @param schema the schema
     * @param sources the sources it was mapped from
     * @return the entities and relationships, in the order they're drawn
     */
    public static SchemaItems entities(Schema schema, List<Source> sources) {
        return Emit.emit(schema, sources);
    }

    /**
     * The {@code database/v0} extraction of {@code sources} (paths and contents) by the default stages' mapping, with
     * physical names by {@code naming}, without a revision to read: what a test or a tool checks a mapping with. Its
     * {@code presence} is the extractor's to report, from the subject it checked ({@link #extract}).
     *
     * @param sources each source's path and text
     * @param naming the physical naming strategy
     * @return the extraction, before the SDK finishes it
     * @throws ExtractorFailedException a source that names the persistence package doesn't parse
     */
    public static Extraction extractSources(List<Map.Entry<String, String>> sources, Naming naming) {
        List<Source> parsed = parse(sources);
        Schema schema = schema(parsed, naming);
        SchemaItems items = entities(schema, parsed);
        return Extraction.of(JpaDatabase.extraction(
                naming, parsed, schema, items.entities(), items.relationships(), new JsonObject()));
    }

    /**
     * The project's source files to scan among {@code files}, in order of code point: those the selections
     * {@code sources} ({@link JpaSchemaOptions#sources}) name, or discovery finds without them, less those the globs
     * {@code exclude} match. Both are checked first, as {@code inputs.sources} and {@code inputs.exclude} are. A
     * selection the revision lacks is recorded as a missing anchor of the subject; the files stage also lists it as a
     * missing input when the revision has another.
     *
     * @param request the request whose revision has the files
     * @param files the project's files, relative to it
     * @param sources the selections, or null to discover the sources
     * @param exclude globs of sources to leave out
     * @return the files
     * @throws ExtractorFailedException a selection or exclusion is invalid, or a selected file isn't a source
     */
    public static List<String> select(Request request, List<String> files, List<String> sources, List<String> exclude) {
        return Sources.select(request, files, sources, exclude);
    }

    /**
     * The files stage ({@link #STAGE_FILES}): the Java and Kotlin sources the selections {@code sources} name (every
     * one
     * outside test sources without them) but those the globs {@code exclude} match ({@link JpaSchemaOptions#sources},
     * {@link JpaSchemaOptions#exclude}, checked as their inputs are), read and parsed.
     *
     * @param sources the selections, or null to discover the sources
     * @param exclude globs of sources to leave out
     * @return the stage
     */
    public static Stage<JpaDatabase> files(List<String> sources, List<String> exclude) {
        List<String> selections = sources == null ? null : List.copyOf(sources);
        List<String> excluded = List.copyOf(exclude);
        return new Stage<>(STAGE_FILES, database -> database.readFiles(selections, excluded));
    }

    /**
     * The schema stage ({@link #STAGE_SCHEMA}): the sources' JPA mappings as tables, with physical names by
     * {@code naming} ({@link JpaSchemaOptions#naming}, or a team's own strategy).
     *
     * @param naming the physical naming strategy
     * @return the stage
     */
    public static Stage<JpaDatabase> schemaStage(Naming naming) {
        return new Stage<>(STAGE_SCHEMA, database -> database.map(naming));
    }

    /**
     * The entities stage ({@link #STAGE_ENTITIES}): each table, its columns, keys and indexes, the foreign keys between
     * them and the enums columns store.
     *
     * @return the stage
     */
    public static Stage<JpaDatabase> entitiesStage() {
        return new Stage<>(STAGE_ENTITIES, JpaDatabase::draw);
    }

    /**
     * The {@code jpa-schema} built-in: its stages, in order, the files and schema stages given their parts of
     * {@code options}.
     *
     * @param options the definition's inputs
     * @return the composition
     */
    public static Pipeline<JpaDatabase> defaults(JpaSchemaOptions options) {
        return new Pipeline<>(List.of(
                files(options.sources(), options.exclude()), schemaStage(options.naming()), entitiesStage()));
    }

    /**
     * The built-in for a definition without inputs ({@link JpaSchemaOptions#defaults()}).
     *
     * @return the composition
     */
    public static Pipeline<JpaDatabase> defaults() {
        return defaults(JpaSchemaOptions.defaults());
    }

    /**
     * The extraction {@code compose(options)} makes of the revision {@code request} examines, the definition's inputs
     * read into {@link JpaSchemaOptions} first: the built-in's, for {@code JpaSchema::defaults}. A composition that
     * names a stage it lacks fails as it's composed, before anything is read. With a snapshot
     * ({@link JpaSchemaOptions#snapshot}), it is the pre-exported schema, read without parsing. Discovered sources (no
     * {@code inputs.sources}) make the subject the sources that declare an entity: a revision without one is absent.
     *
     * @param request the request
     * @param compose the composition for the options: {@code JpaSchema::defaults}, or the defaults with stages of a
     *     team's own
     * @return the extraction, which the entry point finishes and writes
     * @throws ExtractorFailedException an input is invalid, a source or the snapshot can't be read, or a source doesn't
     *     parse
     * @throws StageFailedException a stage failed; its exception is the cause
     * @throws IllegalStateException the composition names a stage it lacks
     */
    public static Extraction extract(Request request, Function<JpaSchemaOptions, Pipeline<JpaDatabase>> compose) {
        JpaSchemaOptions options = JpaSchemaOptions.read(request);
        Pipeline<JpaDatabase> pipeline = compose.apply(options);
        if (options.snapshot() != null) {
            return Snapshots.read(request, options.snapshot());
        }
        JpaDatabase database = new JpaDatabase(request);
        pipeline.run(database);
        JsonObject extraction = database.extraction();
        if (database.discovered()) {
            // Discovered, the subject is the sources that declare an entity: a revision without one (before the
            // application had any) is absent, and the globs it looked for are its missing inputs.
            List<String> declaring = extraction.array("entities").isEmpty()
                    ? List.of()
                    : InputValues.strings(extraction.object("metadata").get("sources"), "metadata.sources");
            Subjects.matchesAny(request, Sources.DISCOVERED, declaring, extraction);
        }
        return Extraction.of(Snapshots.databaseExtraction(extraction));
    }

    /**
     * Runs {@code compose(options)} as an extractor process: reads the request on stdin and writes the extraction on
     * stdout ({@link Extractor#run(Extractor.Extract)}). The built-in is {@code run(JpaSchema::defaults)}.
     *
     * @param compose the composition for the options
     */
    public static void run(Function<JpaSchemaOptions, Pipeline<JpaDatabase>> compose) {
        Extractor.run(request -> extract(request, compose));
    }
}
