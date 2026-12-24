package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.TreeMap;

/**
 * The items a composition's stages draw: each kept once by ID, the first drawn standing, and written in order of ID
 * (UTF-16 code units, the Engine's order), so the extraction doesn't depend on the order the stages met them. Entities
 * and relationships share one set of IDs. The graph keeps its own copy of each item: changing an item after drawing it
 * doesn't change the graph.
 */
public final class Graph {
    private final TreeMap<String, Entity> entities = new TreeMap<>();
    private final TreeMap<String, Relationship> relationships = new TreeMap<>();
    private final List<String> reserved;

    /**
     * An empty graph, whose built-in reserves the namespaces {@code reserved} for its own items.
     *
     * @param reserved the namespaces only the built-in draws in; {@link #draw} refuses them
     */
    public Graph(String... reserved) {
        this.reserved = List.of(reserved);
    }

    /**
     * The namespaces the built-in reserves for its own items.
     *
     * @return the namespaces
     */
    public List<String> reserved() {
        return reserved;
    }

    /**
     * Draws an extension's entity, whose ID is {@code <namespace>:<key>} in a namespace of its own (see
     * {@link ExtensionNamespace}), not one the built-in reserves. A built-in's stages use {@link #add}.
     *
     * @param entity the entity
     * @return the entity's ID
     * @throws IllegalArgumentException its ID isn't in a namespace, or is in a reserved one, or it lacks an ID, kind or
     *     label
     * @throws IllegalStateException a relationship has its ID
     */
    public String draw(Entity entity) {
        String id = entity.id() == null ? "" : entity.id();
        int colon = id.indexOf(':');
        if (colon < 0) {
            throw new IllegalArgumentException(
                    "The entity " + Json.quote(id) + " needs an ID in a namespace of its own, <namespace>:<key>");
        }
        new ExtensionNamespace(id.substring(0, colon), reserved).id(id.substring(colon + 1));
        return add(entity);
    }

    /**
     * Adds an entity with any ID, a reserved namespace's included: what a built-in's stages draw. An extension uses
     * {@link #draw}.
     *
     * @param entity the entity
     * @return the entity's ID
     * @throws IllegalArgumentException it lacks an ID, kind or label
     * @throws IllegalStateException a relationship has its ID
     */
    public String add(Entity entity) {
        if (blank(entity.id()) || blank(entity.kind()) || entity.label() == null) {
            throw new IllegalArgumentException("An entity needs an ID, a kind and a label");
        }
        if (relationships.containsKey(entity.id())) {
            throw new IllegalStateException("An entity and a relationship share the ID " + Json.quote(entity.id()));
        }
        entities.putIfAbsent(entity.id(), copy(entity));
        return entity.id();
    }

    /**
     * Connects the entity {@code from} to the entity {@code to} with a relationship of {@code kind}, whose ID is
     * {@link #relationshipId}'s.
     *
     * @param kind what the link is, such as {@code contains}
     * @param from the ID of the entity it starts at
     * @param to the ID of the entity it ends at
     * @return the relationship's ID
     * @throws IllegalArgumentException the kind or an endpoint is empty
     * @throws IllegalStateException an entity has its ID, or a relationship of another kind or other endpoints does
     */
    public String connect(String kind, String from, String to) {
        return connect(new Relationship().id(relationshipId(kind, from, to)).kind(kind).from(from).to(to));
    }

    /**
     * Adds {@code relationship}, with its own ID, label, data and evidence.
     *
     * @param relationship the relationship
     * @return the relationship's ID
     * @throws IllegalArgumentException it lacks an ID, a kind or an endpoint
     * @throws IllegalStateException an entity has its ID, or a relationship of another kind or other endpoints does
     */
    public String connect(Relationship relationship) {
        String id = relationship.id();
        if (blank(id) || blank(relationship.kind()) || blank(relationship.from()) || blank(relationship.to())) {
            throw new IllegalArgumentException("A relationship needs an ID, a kind and both endpoints");
        }
        if (entities.containsKey(id)) {
            throw new IllegalStateException("An entity and a relationship share the ID " + Json.quote(id));
        }
        Relationship existing = relationships.get(id);
        if (existing == null) {
            relationships.put(id, copy(relationship));
        } else if (!sameLink(existing, relationship)) {
            throw new IllegalStateException(
                    "The relationship ID " + Json.quote(id) + " identifies two links of other kinds or endpoints");
        }
        return id;
    }

    /**
     * The ID of the relationship of {@code kind} from one entity to another: {@code kind:from->to}.
     *
     * @param kind what the link is
     * @param from the ID of the entity it starts at
     * @param to the ID of the entity it ends at
     * @return the ID
     * @throws IllegalArgumentException the kind or an endpoint is blank
     */
    public static String relationshipId(String kind, String from, String to) {
        if (blank(kind) || blank(from) || blank(to)) {
            throw new IllegalArgumentException("A relationship's ID needs its kind and both endpoints");
        }
        return kind + ":" + from + "->" + to;
    }

    /**
     * A copy of the graph's entities, in order of ID.
     *
     * @return the entities
     */
    public List<Entity> entities() {
        List<Entity> copies = new ArrayList<>();
        entities.values().forEach(entity -> copies.add(copy(entity)));
        return copies;
    }

    /**
     * A copy of the graph's relationships, in order of ID.
     *
     * @return the relationships
     */
    public List<Relationship> relationships() {
        List<Relationship> copies = new ArrayList<>();
        relationships.values().forEach(relationship -> copies.add(copy(relationship)));
        return copies;
    }

    /**
     * An extraction of {@code schema} holding a copy of the graph's items, in order of ID.
     *
     * @param schema the domain schema the extraction follows, such as {@code graph/v0}
     * @return the extraction
     */
    public Extraction toExtraction(String schema) {
        if (blank(schema)) {
            throw new IllegalArgumentException("An extraction needs a schema");
        }
        return new Extraction()
                .protocolVersion(Contract.PROTOCOL_VERSION)
                .schema(schema)
                .entities(entities())
                .relationships(relationships());
    }

    private static boolean sameLink(Relationship left, Relationship right) {
        return Objects.equals(left.kind(), right.kind())
                && Objects.equals(left.from(), right.from())
                && Objects.equals(left.to(), right.to());
    }

    private static boolean blank(String text) {
        return text == null || text.isBlank();
    }

    private static Entity copy(Entity entity) {
        return Entity.of(entity.json().deepCopy());
    }

    private static Relationship copy(Relationship relationship) {
        return Relationship.of(relationship.json().deepCopy());
    }
}
