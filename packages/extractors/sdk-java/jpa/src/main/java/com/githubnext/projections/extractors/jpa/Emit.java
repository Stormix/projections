package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The {@code database/v0} extraction of a mapped schema, in the shape the other schema extractors use: {@code table},
 * {@code column}, {@code constraint} and {@code enum} entities joined by {@code contains}, {@code constrains},
 * {@code references}, {@code foreign-key} and {@code enum-type} relationships.
 */
final class Emit {
    private final List<Source> sources;
    private final List<Entity> entities = new ArrayList<>();
    private final List<Relationship> relationships = new ArrayList<>();
    private final Set<String> ids = new HashSet<>();

    private Emit(List<Source> sources) {
        this.sources = sources;
    }

    /** The extraction's entities and relationships. */
    static SchemaItems emit(Schema schema, List<Source> sources) {
        Emit builder = new Emit(sources);
        Map<String, String> enums = enumIds(schema);
        schema.enums().forEach((qualified, enumeration) -> builder.entity(
                "enum",
                enums.get(qualified),
                enumeration.name(),
                new JsonObject().with("values", JsonArray.ofStrings(enumeration.values())),
                enumeration.span()));
        for (Table table : schema.tables()) {
            String identity = tableId(table.key());
            JsonObject data = new JsonObject()
                    .with("namespace", nullable(table.key().namespace()))
                    .with("origin", table.origin().value());
            builder.entity("table", identity, table.key().name(), data, table.span());
            Set<String> primary = new HashSet<>();
            for (Key key : table.keys()) {
                if (key.kind() == KeyKind.PRIMARY) {
                    primary.addAll(key.columns());
                }
            }
            for (Column column : table.columns()) {
                builder.column(identity, column, primary.contains(column.name()), enums);
            }
        }
        for (Table table : schema.tables()) {
            String identity = tableId(table.key());
            for (Key key : table.keys()) {
                builder.key(table, identity, key);
            }
            for (Foreign foreign : table.foreign()) {
                builder.foreign(schema, table, identity, foreign);
            }
        }
        return new SchemaItems(builder.entities, builder.relationships);
    }

    private static String id(String kind, String... parts) {
        List<String> encoded = new ArrayList<>();
        for (String part : parts) {
            encoded.add(Text.percent(part));
        }
        return kind + ":" + String.join("/", encoded);
    }

    static String tableId(TableKey key) {
        return id("table", key.namespace() == null ? "" : key.namespace(), key.name());
    }

    private static String columnId(String table, String name) {
        return id("column", table, name);
    }

    private static JsonValue nullable(String value) {
        return value == null ? JsonNull.NULL : JsonString.of(value);
    }

    private static JsonValue nullable(Long value) {
        return value == null ? JsonNull.NULL : JsonNumber.of(value);
    }

    private JsonArray evidence(Span span) {
        JsonObject location = new JsonObject().with("line", JsonNumber.of(Math.max(span.line(), 1)));
        JsonObject evidence = new JsonObject()
                .with("kind", "jpa-mapping")
                .with("source", sources.get(span.file()).path())
                .with("location", location);
        return new JsonArray(List.of(evidence));
    }

    /** Adds an entity unless one with its ID is there already; whether it did. */
    private boolean entity(String kind, String identity, String label, JsonObject data, Span span) {
        if (!ids.add(identity)) {
            return false;
        }
        entities.add(Entity.of(new JsonObject()
                .with("id", identity)
                .with("kind", kind)
                .with("label", label)
                .with("data", data)
                .with("confidence", "authoritative")
                .with("evidence", evidence(span))));
        return true;
    }

    private void relationship(String kind, String from, String to, String discriminator, Span span) {
        String identity = id(kind, from, to, discriminator);
        if (ids.add(identity)) {
            relationships.add(Relationship.of(new JsonObject()
                    .with("id", identity)
                    .with("kind", kind)
                    .with("from", from)
                    .with("to", to)
                    .with("confidence", "authoritative")
                    .with("evidence", evidence(span))));
        }
    }

    private void column(String table, Column column, boolean primary, Map<String, String> enums) {
        String identity = columnId(table, column.name());
        JsonObject data = new JsonObject()
                .with("table", table)
                .with("type", column.type())
                .with("databaseType", nullable(column.definition()))
                .with("nullable", JsonBoolean.of(column.nullable()))
                .with("primaryKey", JsonBoolean.of(primary))
                .with("length", nullable(column.length()))
                .with("precision", nullable(column.precision()))
                .with("scale", nullable(column.scale()))
                .with("generated", nullable(column.generated()))
                .with("enumerated", nullable(column.enumerated()))
                .with("default", nullable(column.defaultValue()))
                .with("version", JsonBoolean.of(column.version()))
                .with("lob", JsonBoolean.of(column.lob()))
                .with("discriminator", JsonBoolean.of(column.discriminator()));
        if (entity("column", identity, column.name(), data, column.span())) {
            relationship("contains", table, identity, "", column.span());
            String enumeration = column.enumeration() == null ? null : enums.get(column.enumeration());
            if (enumeration != null) {
                relationship("enum-type", identity, enumeration, "", column.span());
            }
        }
    }

    private void constrains(String constraint, Table table, String tableId, List<String> columns, Span span) {
        for (String column : columns) {
            if (table.column(column) != null) {
                relationship("constrains", constraint, columnId(tableId, column), "", span);
            }
        }
    }

    private void key(Table table, String tableId, Key key) {
        String kind = key.kind().value();
        String identity = id("constraint", tableId, kind, key.name() != null ? key.name() : Text.stable(key.columns()));
        String label = key.name() != null ? key.name() : kind + " (" + String.join(", ", key.columns()) + ")";
        JsonObject data = new JsonObject()
                .with("table", tableId)
                .with("type", kind)
                .with("columns", JsonArray.ofStrings(key.columns()))
                .with("databaseName", nullable(key.name()));
        if (key.orders() != null) {
            data.put("orders", JsonArray.ofStrings(key.orders()));
        }
        if (key.kind() == KeyKind.UNIQUE && key.index()) {
            data.put("index", JsonBoolean.TRUE);
        }
        if (entity("constraint", identity, label, data, key.span())) {
            relationship("contains", tableId, identity, "", key.span());
            constrains(identity, table, tableId, key.columns(), key.span());
        }
    }

    private void foreign(Schema schema, Table table, String tableId, Foreign foreign) {
        String target = tableId(foreign.target());
        String identity = id("constraint", tableId, "foreign-key", Text.stable(foreign.columns()), target);
        String label = "foreign-key (" + String.join(", ", foreign.columns()) + ")";
        JsonObject data = new JsonObject()
                .with("table", tableId)
                .with("type", "foreign-key")
                .with("columns", JsonArray.ofStrings(foreign.columns()))
                .with("target", target)
                .with("references", JsonArray.ofStrings(foreign.references()))
                .with("databaseName", nullable(foreign.name()))
                .with("onDelete", nullable(foreign.onDelete()))
                .with("onUpdate", JsonNull.NULL);
        if (!entity("constraint", identity, label, data, foreign.span())) {
            return;
        }
        relationship("contains", tableId, identity, "", foreign.span());
        Table referenced = schema.table(foreign.target());
        if (referenced != null) {
            relationship("references", identity, target, "", foreign.span());
        }
        constrains(identity, table, tableId, foreign.columns(), foreign.span());
        int pairs = Math.min(foreign.columns().size(), foreign.references().size());
        for (int at = 0; at < pairs; at++) {
            String column = foreign.columns().get(at);
            String reference = foreign.references().get(at);
            if (table.column(column) != null && referenced != null && referenced.column(reference) != null) {
                String from = columnId(tableId, column);
                relationship("foreign-key", from, columnId(target, reference), identity, foreign.span());
            }
        }
    }

    /** Enum IDs by qualified name: {@code enum:<name>}, or {@code enum:<qualified name>} for names two enums share. */
    private static Map<String, String> enumIds(Schema schema) {
        Map<String, Integer> counts = new HashMap<>();
        schema.enums().values().forEach(enumeration -> counts.merge(enumeration.name(), 1, Integer::sum));
        Map<String, String> ids = new HashMap<>();
        schema.enums().forEach((qualified, enumeration) -> {
            String name = counts.get(enumeration.name()) > 1 ? qualified : enumeration.name();
            ids.put(qualified, id("enum", name));
        });
        return ids;
    }
}
