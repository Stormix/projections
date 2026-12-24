package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.domains.Database;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Evidence;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.schema.Location;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.List;

/** The generated types: typed views over JSON, so what they read is written back exactly. */
final class RecordTest {
    @Test
    void writesThroughToTheirJson() {
        Extraction extraction = new Extraction();
        extraction.entities().add(new Entity().id("a").kind("k").label("A"));
        Entity entity = extraction.entities().get(0);
        entity.evidence(List.of(new Evidence().kind("file").source("a.yaml").location(new Location().line(3))));
        entity.evidence().get(0).location().column(5);
        assertEqual(
                "{\"entities\":[{\"id\":\"a\",\"kind\":\"k\",\"label\":\"A\",\"evidence\":[{\"kind\":\"file\",\"source\":\"a.yaml\","
                        + "\"location\":{\"line\":3,\"column\":5}}]}],\"relationships\":[]}",
                extraction.toString());
        entity.evidence(null);
        assertEqual(null, entity.evidence());
    }

    @Test
    void keepNullsAndFieldsTheyDoNotKnow() {
        String text = "{\"id\":\"a\",\"kind\":\"k\",\"label\":\"A\",\"confidence\":null,\"futureField\":{\"x\":[1]}}";
        Entity entity = Entity.of((JsonObject) Json.parse(text));
        assertEqual(null, entity.confidence());
        assertEqual(text, entity.toString());
    }

    @Test
    void sayWhichFieldIsNotWhatItsTypeSays() {
        Entity entity = Entity.of((JsonObject) Json.parse("{\"id\":1}"));
        IllegalStateException wrong = assertThrows(IllegalStateException.class, entity::id);
        assertEqual("Entity.id: Expected a string, not a number", wrong.getMessage());
    }

    @Test
    void domainFactoriesDrawTheirKind() {
        Entity column = Database.column("column:users.id", "id", new Database.ColumnData().type("int").primaryKey(true));
        assertEqual("{\"id\":\"column:users.id\",\"kind\":\"column\",\"label\":\"id\",\"data\":{\"type\":\"int\",\"primaryKey\":true}}",
                column.toString());
        Relationship key = Database.foreignKey("fk", "a", "b", new Database.ForeignKeyData().columns(List.of("a_id")));
        assertEqual("foreign-key", key.kind());
    }
}
