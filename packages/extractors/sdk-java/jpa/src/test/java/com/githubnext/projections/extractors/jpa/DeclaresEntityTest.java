package com.githubnext.projections.extractors.jpa;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.schema.Entity;
import java.util.List;
import java.util.Map;

/** Only persistence annotations declare entities, whether the mapping or {@code declaresEntity} reads them. */
public final class DeclaresEntityTest {
    /** The IDs of the tables {@code source}, at {@code path}, maps with JPA's names. */
    private static List<String> tables(String path, String source) {
        return JpaSchema.extractSources(List.of(Map.entry(path, source)), Naming.jpa()).entities().stream()
                .filter(entity -> "table".equals(entity.kind()))
                .map(Entity::id)
                .toList();
    }

    @Test
    void onlyPersistenceAnnotationsDeclareEntities() {
        String other = "import com.example.store.Entity;\n@Entity class Note { @Id Long id; }";
        String qualified = "@jakarta.persistence.Entity class Note { @jakarta.persistence.Id Long id; }";
        String wildcard = "import javax.persistence.*;\n@Entity class Note { @Id Long id; }";
        String alias = "import jakarta.persistence.Entity as Persisted\nimport jakarta.persistence.Id\n"
                + "@Persisted class Note(@Id var id: Long? = null)";
        assertEqual(List.of(), tables("Note.java", other));
        for (Map.Entry<String, String> source : List.of(
                Map.entry("Note.java", qualified), Map.entry("Note.java", wildcard), Map.entry("Note.kt", alias))) {
            assertEqual(List.of("table:/Note"), tables(source.getKey(), source.getValue()));
            assertTrue(JpaSchema.declaresEntity(source.getKey(), source.getValue()), source.getValue());
        }
        assertTrue(!JpaSchema.declaresEntity("Note.java", other), other);
        String comment = "// @Entity jakarta.persistence\nclass Note {}";
        assertTrue(!JpaSchema.declaresEntity("Note.java", comment), comment);
    }
}
