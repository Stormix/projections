use super::*;

/// Discovery scans Java and Kotlin sources outside test source sets.
#[test]
fn discovery_leaves_out_test_sources() {
    for path in ["src/main/java/shop/Order.java", "app/src/main/kotlin/Order.kt", "Order.java"] {
        assert!(discovers(path), "{path}");
    }
    for path in [
        "src/test/java/shop/OrderTest.java",
        "src/testFixtures/kotlin/Order.kt",
        "src/integrationTest/java/Order.java",
        "tests/Order.java",
        "src/main/resources/orders.sql",
    ] {
        assert!(!discovers(path), "{path}");
    }
}

/// Explore's check reads JPA's `@Entity` as the library does in the common cases: written qualified, imported by name,
/// under a Kotlin alias or by a wildcard, never another package's, one in a comment or a literal, or a name a type of
/// the file declares.
#[test]
fn only_persistence_annotations_declare_entities() {
    let declaring = [
        (
            "Note.java",
            "@jakarta.persistence.Entity class Note { @jakarta.persistence.Id Long id; }",
        ),
        ("Note.java", "import javax.persistence.*;\n@Entity class Note { @Id Long id; }"),
        ("Note.java", "import jakarta.persistence.Entity;\n@Entity\npublic class Note {}"),
        (
            "Note.kt",
            "import jakarta.persistence.Entity as Persisted\nimport jakarta.persistence.Id\n@Persisted class Note(@Id var id: Long? = null)",
        ),
        (
            "Note.kt",
            "package shop\nimport javax.persistence.Entity\n@Entity class Line(val id: Long)\n",
        ),
        (
            "Note.kt",
            "import jakarta.persistence.*\n@[Table(name = \"notes\") Entity] class Note(@Id var id: Long? = null)",
        ),
        (
            "Note.kt",
            "import jakarta.persistence.Entity as `Persisted`\n@`Persisted` class Note(var id: Long? = null)",
        ),
        // Whitespace, a line break or a comment may split a package path.
        (
            "Note.java",
            "import jakarta.\n    persistence.Entity;\n@Entity class Note { Long id; }",
        ),
        (
            "Note.java",
            "import jakarta . /* JPA */ persistence.*;\n@Entity class Note { Long id; }",
        ),
        ("Note.java", "@jakarta.\n  persistence.Entity class Note { Long id; }"),
        // A type named `Entity` nested in an unrelated class isn't in scope at the top level.
        (
            "Order.java",
            "import jakarta.persistence.*;\nclass Helper { class Entity {} }\n@Entity class Order { @Id Long id; }",
        ),
        (
            "Order.java",
            "import jakarta.persistence.*;\n// a comment with a \" quote\n@Entity class Order { String s = \"@Id\"; char c = '\"'; }",
        ),
    ];
    for (path, source) in declaring {
        assert!(declares_entity(path, source), "{source}");
    }
    let not_declaring = [
        ("Note.java", "import com.example.store.Entity;\n@Entity class Note { @Id Long id; }"),
        ("Note.java", "// @Entity jakarta.persistence\nclass Note {}"),
        ("Note.java", "import jakarta.persistence.*;\n/* @Entity */ class Note {}"),
        ("Note.java", "class Note { String s = \"@Entity jakarta.persistence\"; }"),
        (
            "Note.java",
            "import jakarta.persistence.*;\nimport org.example.store.Entity;\n@Entity class Doc {}",
        ),
        (
            "Note.java",
            "package shop;\nimport jakarta.persistence.*;\n@interface Entity {}\n@Entity class Note { @Id Long id; }",
        ),
        (
            "Note.java",
            "import jakarta.persistence.*;\nenum Entity { A }\n@Entity class Note { @Id Long id; }",
        ),
        // One nested in the type the annotation is inside is.
        (
            "Outer.java",
            "import jakarta.persistence.*;\nclass Outer { @interface Entity {} @Entity static class Inner { @Id Long id; } }",
        ),
        // Kotlin labels, defined or named by a break or return, aren't annotations.
        (
            "Note.kt",
            "import jakarta.persistence.*\nfun f() { Entity@ for (i in 1..2) { break@Entity } }\nclass Note",
        ),
        (
            "Note.kt",
            "import jakarta.persistence.*\nfun f() = listOf(1).forEach { return@Entity }\nclass Note",
        ),
        (
            "Note.kt",
            "import jakarta.persistence.*\n/* outer /* @Entity */ still */ class Note",
        ),
        ("Note.java", "String s = \"\"\"\n  @Entity jakarta.persistence\n\"\"\";"),
    ];
    for (path, source) in not_declaring {
        assert!(!declares_entity(path, source), "{source}");
    }
}
