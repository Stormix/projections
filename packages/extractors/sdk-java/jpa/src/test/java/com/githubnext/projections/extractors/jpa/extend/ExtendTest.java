package com.githubnext.projections.extractors.jpa.extend;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.testing.Composition;
import com.githubnext.projections.extractor.testing.Preservation;
import com.githubnext.projections.extractors.jpa.Fixtures;
import com.githubnext.projections.extractors.jpa.JpaDatabase;
import com.githubnext.projections.extractors.jpa.JpaSchema;
import com.githubnext.projections.extractors.jpa.JpaSchemaOptions;
import com.githubnext.projections.extractors.jpa.Naming;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;

/**
 * The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's physical naming strategy
 * composed on top of the built-in's default composition, through the public library alone, without changing the
 * built-in. Its convention is the example the README's "Extending" section shows: the schema stage made with the team's
 * {@code PhysicalNamingStrategy}, which prefixes every table with {@code shop_}.
 */
public final class ExtendTest {
    private static final String ORDER = """
            package com.example.shop;

            import jakarta.persistence.*;
            import java.util.*;

            @Entity
            public class PurchaseOrder {
                @Id Long id;
                @ManyToOne Customer customer;
                @ManyToMany Set<Coupon> appliedCoupons;
                @ElementCollection List<String> giftNotes;
            }
            """;

    private static final String CUSTOMER = """
            package com.example.shop;

            import jakarta.persistence.*;

            @Entity
            public class Customer {
                @Id Long id;
                @Column(name = "emailAddress") String email;
            }
            """;

    private static final String COUPON = """
            package com.example.shop;

            import jakarta.persistence.*;

            @Entity @Table(name = "\\"LegacyCoupon\\"")
            public class Coupon {
                @Id String code;
            }
            """;

    /** The prefix the team's strategy gives every table. */
    private static final String PREFIX = "shop_";

    /**
     * The team's {@code PhysicalNamingStrategy}: the naming {@code base} (Spring Boot's, here), every table prefixed.
     */
    static Naming shopNaming(Naming base) {
        return base.tables(logical -> PREFIX + base.table(logical)).named("shop");
    }

    /** The convention on top of the built-in: its schema stage made with the team's naming. */
    static Pipeline<JpaDatabase> compose(JpaSchemaOptions options) {
        return JpaSchema.defaults(options)
                .replace(JpaSchema.STAGE_SCHEMA, JpaSchema.schemaStage(shopNaming(options.naming())));
    }

    /** A stage of the team's own, for compositions. */
    private static Stage<JpaDatabase> mine() {
        return new Stage<>("mine", database -> {});
    }

    /** The extraction {@code compose} makes of the shop at {@code root}, with Spring Boot's naming, finished. */
    private static Extraction extraction(Path root, Function<JpaSchemaOptions, Pipeline<JpaDatabase>> compose) {
        Request request = Request.read(Fixtures.request(root, Json.parse("{\"naming\":\"spring-boot\"}")));
        return request.finish(JpaSchema.extract(request, compose));
    }

    /** The labels of {@code extraction}'s tables. */
    private static Set<String> tables(Extraction extraction) {
        Set<String> tables = new TreeSet<>();
        for (Entity entity : extraction.entities()) {
            if ("table".equals(entity.kind())) {
                tables.add(entity.label());
            }
        }
        return tables;
    }

    /** {@code extraction} with the team's prefix taken out of every string, IDs and references included. */
    private static Extraction unprefixed(Extraction extraction) {
        return Extraction.of((JsonObject) unprefixed(extraction.json()));
    }

    private static JsonValue unprefixed(JsonValue value) {
        if (value instanceof JsonString text) {
            return JsonString.of(text.value().replace(PREFIX, ""));
        } else if (value instanceof JsonArray array) {
            List<JsonValue> items = new ArrayList<>();
            array.forEach(item -> items.add(unprefixed(item)));
            return new JsonArray(items);
        } else if (value instanceof JsonObject object) {
            JsonObject copy = new JsonObject();
            object.forEach((name, member) -> copy.put(name, unprefixed(member)));
            return copy;
        } else {
            return value;
        }
    }

    @Test
    void aTeamsNamingStrategyComposesOnTheDefault() {
        Path root = Fixtures.revision(Map.of(
                "src/main/java/com/example/shop/PurchaseOrder.java", ORDER,
                "src/main/java/com/example/shop/Customer.java", CUSTOMER,
                "src/main/java/com/example/shop/Coupon.java", COUPON));
        try {
            String refused = Fixtures.readsRefused();
            if (refused != null) {
                // Where the SDK refuses to read the revision, the built-in fails reading its sources instead.
                String written = Fixtures.run(
                        request -> JpaSchema.extract(request, JpaSchema::defaults), Fixtures.request(root, Json.parse("{}")));
                assertTrue(written.contains(refused), written);
                return;
            }
            Extraction builtIn = extraction(root, JpaSchema::defaults);
            Extraction extended = extraction(root, ExtendTest::compose);
            assertEqual(
                    Set.of(
                            "LegacyCoupon",
                            "customer",
                            "purchase_order",
                            "purchase_order_applied_coupons",
                            "purchase_order_gift_notes"),
                    tables(builtIn));
            // Every table the strategy names is prefixed: an entity's, a collection table's, and a join table's, whose
            // implicit name is built from its owner's prefixed name and prefixed again, as Hibernate does. A quoted
            // name is kept as written.
            assertEqual(
                    Set.of(
                            "LegacyCoupon",
                            "shop_customer",
                            "shop_purchase_order",
                            "shop_shop_purchase_order_applied_coupons",
                            "shop_purchase_order_gift_notes"),
                    tables(extended));
            assertEqual("shop", extended.metadata().string("naming"));

            // Everything else is as the built-in draws it, on the renamed tables: with the prefix taken out, every item
            // the built-in draws is there, unchanged, and nothing more; and the composition is deterministic.
            Composition composition = Preservation.compose(
                    () -> extraction(root, JpaSchema::defaults),
                    () -> unprefixed(extraction(root, ExtendTest::compose)));
            assertEqual(List.of(), composition.added());
        } finally {
            Fixtures.delete(root);
        }
    }

    @Test
    void aCompositionNamingAStageItLacksFailsBeforeAnyStageRuns() {
        Request request = Request.read(Fixtures.request("empty", Json.parse("{}")));
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> JpaSchema.extract(
                request,
                options -> JpaSchema.defaults(options)
                        .before(JpaSchema.STAGE_FILES, new Stage<>("fails", database -> {
                            throw new IllegalStateException("an earlier stage failed");
                        }))
                        .after("tables", mine())));
        assertTrue(error.getMessage().contains("a stage after `tables`, which it doesn't have")
                && error.getMessage().contains("jpa-schema/files, jpa-schema/schema, jpa-schema/entities"),
                error.getMessage());
    }

    @Test
    void theFirstMissingStageIsReported() {
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> JpaSchema.defaults()
                .replace("nope", mine())
                .without("missing nope"));
        String message = error.getMessage();
        assertTrue(message.contains("a stage in place of `nope`, which it doesn't have"), message);
        assertTrue(!error.getMessage().contains("missing nope"), error.getMessage());
    }

    @Test
    void aMissingStageFailsBeforeASnapshotIsRead() {
        Path root = Fixtures.revision(Map.of("snapshot.json", "not json"));
        try {
            String request = Fixtures.request(root, Json.parse("{\"snapshot\":\"snapshot.json\"}"));
            // The snapshot isn't JSON, so reading it fails, but the composition's failure comes first.
            String read = Fixtures.run(given -> JpaSchema.extract(given, JpaSchema::defaults), request);
            String refused = Fixtures.readsRefused();
            assertTrue(read.contains(refused == null ? "Cannot read JSON input snapshot.json" : refused), read);
            assertTrue(!read.contains("which it doesn't have"), read);
            IllegalStateException error = assertThrows(IllegalStateException.class, () -> JpaSchema.extract(
                    Request.read(request), options -> JpaSchema.defaults(options).after("tables", mine())));
            String message = error.getMessage();
            assertTrue(message.contains("a stage after `tables`, which it doesn't have"), message);
        } finally {
            Fixtures.delete(root);
        }
    }
}
