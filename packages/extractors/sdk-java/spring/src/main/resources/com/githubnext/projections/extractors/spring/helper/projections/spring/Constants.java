package projections.spring;

import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/** What the helper shares with the extractor that runs it, and the facts its diagnoses rely on. */
final class Constants {
    private Constants() {}

    /**
     * The stderr line that precedes the helper's diagnosis of its failure, the last thing it writes. The extractor
     * ({@code FAILURE_MARKER} in {@code src/constants.rs}) reports the line after it as its own error, so neither the
     * application's logging and stack traces before it nor the build's warnings can stand in for it.
     */
    static final String FAILURE_MARKER = "Projections.Spring failure:";

    /** A line break and the spaces around it, which the diagnosis replaces with one space to stay on one line. */
    static final Pattern LINE_BREAK = Pattern.compile("\\s*\\R\\s*");

    /**
     * The property that turns Hibernate's schema generation on or off, which Hibernate prefers to its legacy
     * {@code hibernate.hbm2ddl.auto}. spring-di sets both to {@code none} ({@code WITHOUT_SERVICES} in
     * {@code src/constants.rs}), and {@code inputs.properties} overrides them.
     */
    static final String SCHEMA_GENERATION_ACTION = "spring.jpa.properties.jakarta.persistence.schema-generation.database.action";

    /** The value of {@link #SCHEMA_GENERATION_ACTION} that has Hibernate create the tables of the application's entities. */
    static final String SCHEMA_GENERATION_CREATE = "create";

    /**
     * The entity manager factory Spring Boot's JPA auto-configuration defines (with Hibernate, the only provider it
     * configures), which is what reads {@link #SCHEMA_GENERATION_ACTION}. Named, as it is in spring-orm, an optional
     * dependency of the application.
     */
    static final String ENTITY_MANAGER_FACTORY_BEAN = "org.springframework.orm.jpa.LocalContainerEntityManagerFactoryBean";

    /**
     * Spring Boot's {@code HibernatePropertiesCustomizer}, by its Spring Boot 3 and 4 names. An application's own
     * customizer runs after Spring Boot assembles Hibernate's settings, so it can ignore the schema generation action
     * or give schema generation a connection of its own.
     */
    static final List<String> HIBERNATE_PROPERTIES_CUSTOMIZERS = List.of(
        "org.springframework.boot.autoconfigure.orm.jpa.HibernatePropertiesCustomizer",
        "org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer");

    /**
     * Getters by which a pool reports that it connects through a data source of its own rather than its JDBC URL
     * (HikariCP's {@code getDataSource} and {@code getDataSourceClassName}, which take precedence over the URL), so the
     * URL doesn't say which database it connects to.
     */
    static final List<String> DATA_SOURCE_OVERRIDE_GETTERS = List.of("getDataSource", "getDataSourceClassName");

    /**
     * Data sources that wrap another without a URL getter of their own, and whose {@code unwrap} returns the one they
     * wrap without connecting: Spring's embedded database, which Spring Boot builds when no connection pool is on the
     * classpath.
     */
    static final Set<String> UNWRAPPABLE_DATA_SOURCES = Set.of(
        "org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseFactory$EmbeddedDataSourceProxy");

    /**
     * The getters connection pools and data sources name their JDBC URL by: HikariCP's {@code getJdbcUrl}, the Tomcat
     * and Commons DBCP pools' and Spring's own data sources' {@code getUrl}, and H2's and Derby's {@code getURL}.
     */
    static final List<String> DATA_SOURCE_URL_GETTERS = List.of("getJdbcUrl", "getUrl", "getURL");

    /** The package of Spring Boot's own classes, such as the auto-configuration that defines its {@code DataSource}. */
    static final String SPRING_BOOT_PACKAGE = "org.springframework.boot.";

    /** JDBC URLs of databases created in memory when the application starts: H2 and Derby. */
    static final List<String> IN_MEMORY_URLS = List.of("jdbc:h2:mem:", "jdbc:derby:memory:");

    /**
     * SQLSTATEs an in-memory database reports for a table that doesn't exist, and for nothing else: the standard 42S02
     * (H2), H2's 42S04 for a database that has no tables yet, and Derby's 42X05.
     */
    static final Set<String> MISSING_TABLE_STATES = Set.of("42S02", "42S04", "42X05");

    /**
     * Annotations {@link Annotations} doesn't record: Kotlin's {@code kotlin.Metadata}, on every Kotlin class, whose
     * attributes are the compiler's serialized declarations and say nothing about a convention.
     */
    static final Set<String> UNRECORDED_ANNOTATIONS = Set.of("kotlin.Metadata");
}
