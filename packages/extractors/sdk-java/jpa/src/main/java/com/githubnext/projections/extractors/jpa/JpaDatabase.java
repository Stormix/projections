package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Relationship;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.SortedSet;
import java.util.TreeSet;

/**
 * What a composition's stages share in one run: the request whose revision they read, the parsed sources, the naming
 * strategy the schema was mapped with, the schema, and the entities, relationships and metadata they draw.
 */
public final class JpaDatabase {
    /** The largest source file read, in bytes. */
    private static final int MAX_SOURCE = 32 * 1024 * 1024;

    /** The summary of a source that can't be read. */
    private static final String UNREADABLE =
            "A Java or Kotlin source can't be read: fix it, or leave it out with inputs.exclude";

    private final Request request;
    private Naming naming = Naming.jpa();
    private final List<Source> sources = new ArrayList<>();
    private boolean discovered;
    private Schema schema = new Schema();
    private final List<Entity> entities = new ArrayList<>();
    private final List<Relationship> relationships = new ArrayList<>();
    private final JsonObject metadata = new JsonObject();

    /**
     * What stages start from for the revision {@code request} examines: no sources, an empty schema, and JPA's naming.
     *
     * @param request the request
     */
    public JpaDatabase(Request request) {
        this.request = Objects.requireNonNull(request, "request");
    }

    /**
     * The request: the revision's files.
     *
     * @return the request
     */
    public Request request() {
        return request;
    }

    /**
     * The physical naming strategy the schema was mapped with, by {@link JpaSchema#STAGE_SCHEMA}, which the
     * extraction's {@code metadata.naming} names.
     *
     * @return the strategy
     */
    public Naming naming() {
        return naming;
    }

    /**
     * Sets the naming strategy {@code metadata.naming} names.
     *
     * @param value the strategy
     */
    public void naming(Naming value) {
        naming = Objects.requireNonNull(value, "naming");
    }

    /**
     * The parsed sources, by {@link JpaSchema#STAGE_FILES}, in order of path.
     *
     * @return the sources, the database's own list
     */
    public List<Source> sources() {
        return sources;
    }

    /**
     * Whether {@link JpaSchema#STAGE_FILES} found the sources by discovery, given no selection: the subject is then the
     * sources that declare an entity, and a revision without one is absent. A selection decides presence as it's read.
     *
     * @return whether it did
     */
    public boolean discovered() {
        return discovered;
    }

    /**
     * Sets whether the sources were discovered.
     *
     * @param value whether they were
     */
    public void discovered(boolean value) {
        discovered = value;
    }

    /**
     * The tables, columns, keys and enums the sources map, by {@link JpaSchema#STAGE_SCHEMA}.
     *
     * @return the schema
     */
    public Schema schema() {
        return schema;
    }

    /**
     * Sets the schema.
     *
     * @param value the schema
     */
    public void schema(Schema value) {
        schema = Objects.requireNonNull(value, "schema");
    }

    /**
     * The extraction's entities, by {@link JpaSchema#STAGE_ENTITIES}.
     *
     * @return the entities, the database's own list
     */
    public List<Entity> entities() {
        return entities;
    }

    /**
     * The extraction's relationships, by {@link JpaSchema#STAGE_ENTITIES}.
     *
     * @return the relationships, the database's own list
     */
    public List<Relationship> relationships() {
        return relationships;
    }

    /**
     * More metadata of the extraction, beside its framework, authority, naming, sources, unresolved references and
     * limitations, which the extraction writes over it.
     *
     * @return the metadata, the database's own object
     */
    public JsonObject metadata() {
        return metadata;
    }

    /**
     * The files stage: the Java and Kotlin sources the selections {@code sources} name (every one outside test sources
     * without them) but those the globs {@code exclude} match, checked as {@code inputs.sources} and
     * {@code inputs.exclude} are ({@link JpaSchema#select}), read and parsed. A source in a legacy encoding still
     * parses:
     * its identifiers and annotations are ASCII, and each byte that isn't UTF-8 reads as U+FFFD.
     *
     * @param sources the selections, or null to discover the sources
     * @param exclude globs of sources to leave out
     * @throws ExtractorFailedException a selection or exclusion is invalid, or a source can't be read, or names the
     *     persistence package and doesn't parse
     */
    public void readFiles(List<String> sources, List<String> exclude) {
        List<String> selected = Sources.select(request, request.files(), sources, exclude);
        discovered = sources == null;
        List<Map.Entry<String, String>> read = new ArrayList<>();
        for (String file : selected) {
            try {
                read.add(Map.entry(file, lossy(request.readBytes(file, MAX_SOURCE))));
            } catch (IOException | RuntimeException unreadable) {
                throw Failures.failing(UNREADABLE, file, unreadable);
            }
        }
        this.sources.clear();
        this.sources.addAll(JpaSchema.parse(read));
    }

    /**
     * {@code bytes} as UTF-8, as Rust's {@code String::from_utf8_lossy} reads them: each maximal subpart of an ill-formed
     * sequence (the longest prefix of a well-formed one, or else one byte) as one U+FFFD, the Unicode Standard's
     * practice (section 3.9), which the JDK's decoder doesn't follow for every sequence.
     */
    static String lossy(byte[] bytes) {
        return Utf8.lossy(bytes);
    }

    /**
     * The schema stage: the sources' JPA mappings as tables, with physical names by {@code naming}, which
     * {@link #naming()} then records.
     *
     * @param naming the physical naming strategy
     */
    public void map(Naming naming) {
        this.naming = Objects.requireNonNull(naming, "naming");
        this.schema = JpaSchema.schema(sources, naming);
    }

    /**
     * The entities stage: each table, its columns, keys and indexes, the foreign keys between them, and the enums
     * columns
     * store, added to {@link #entities()} and {@link #relationships()}.
     */
    public void draw() {
        SchemaItems items = JpaSchema.entities(schema, sources);
        entities.addAll(items.entities());
        relationships.addAll(items.relationships());
    }

    /** The extraction, before the SDK finishes it. */
    JsonObject extraction() {
        return extraction(naming, sources, schema, entities, relationships, metadata);
    }

    /**
     * The extraction of what {@code schema}, mapped from {@code sources} with {@code naming}, draws, before the SDK
     * finishes it.
     */
    static JsonObject extraction(
            Naming naming,
            List<Source> sources,
            Schema schema,
            List<Entity> entities,
            List<Relationship> relationships,
            JsonObject metadata) {
        SortedSet<Integer> files = new TreeSet<>();
        for (Table table : schema.tables()) {
            files.add(table.span().file());
            table.columns().forEach(column -> files.add(column.span().file()));
        }
        schema.enums().values().forEach(enumeration -> files.add(enumeration.span().file()));
        List<String> paths = new ArrayList<>();
        files.forEach(file -> paths.add(sources.get(file).path()));
        JsonObject described = metadata.deepCopy();
        described.put("framework", JsonString.of("jpa"));
        described.put("authority", JsonString.of("JPA annotations in Java and Kotlin sources, parsed by Projections"));
        described.put("naming", JsonString.of(naming.name()));
        described.put("sources", JsonArray.ofStrings(paths));
        described.put("limitations", JsonArray.ofStrings(JpaSchema.LIMITATIONS));
        if (!schema.unresolved().isEmpty()) {
            described.put("unresolved", JsonArray.ofStrings(schema.unresolved()));
        }
        List<JsonValue> entityJson = new ArrayList<>();
        entities.forEach(entity -> entityJson.add(entity.json()));
        List<JsonValue> relationshipJson = new ArrayList<>();
        relationships.forEach(relationship -> relationshipJson.add(relationship.json()));
        return new JsonObject()
                .with("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION))
                .with("schema", JpaSchema.SCHEMA)
                .with("entities", new JsonArray(entityJson))
                .with("relationships", new JsonArray(relationshipJson))
                .with("metadata", described);
    }
}
