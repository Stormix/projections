package projections.spring;

import java.sql.SQLException;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;

/**
 * Whether an application context failed to start because it read a table that its in-memory database doesn't have.
 * spring-di runs no migrations or SQL scripts and turns Hibernate's schema generation off, so an in-memory database
 * starts empty. When that database is Spring Boot's own and the entity manager factory of Spring Boot's JPA
 * auto-configuration, whose schema generation is still off, would create the application's tables in it, the failure
 * names the {@code inputs.properties} that turns schema generation on.
 */
final class MissingSchema {
    private MissingSchema() {}

    /**
     * The database the application context started with. {@code urls}: the JDBC URL each {@code DataSource} bean
     * connects to, as it was built ({@link DataSourceUrls}), {@code null} where unknown. {@code bootDataSources}: every
     * one is Spring Boot's own, so it is the one Spring Boot's JPA auto-configuration generates the schema in.
     * {@code bootJpa}: Spring Boot's JPA would generate the schema there ({@link Jpa#generatesSchema}).
     * {@code generationOff}: its schema generation keeps spring-di's default, off.
     */
    record Database(List<String> urls, boolean bootDataSources, boolean bootJpa, boolean generationOff) {
        /** Whether every data source is Spring Boot's, created in memory when the application starts, so it starts empty. */
        boolean inMemory() {
            return bootDataSources && !urls.isEmpty() && urls.stream()
                .allMatch(url -> url != null && Constants.IN_MEMORY_URLS.stream().anyMatch(url::startsWith));
        }
    }

    /**
     * The application context's JPA. {@code factories}: its entity manager factories; {@code bootDefined}: every one is
     * Spring Boot's auto-configured one, which reads {@code spring.jpa.properties}; {@code bootstrapped}: every one had
     * finished starting, and so generating the schema, before the context failed; {@code customized}: the application
     * customizes Hibernate's settings, after Spring Boot assembles them.
     */
    record Jpa(int factories, boolean bootDefined, boolean bootstrapped, boolean customized) {
        /**
         * Whether setting the schema generation action would have Hibernate create the tables before the failure: Spring
         * Boot's own JPA had started, and nothing of the application's could change the action or where it applies.
         */
        boolean generatesSchema() {
            return factories > 0 && bootDefined && bootstrapped && !customized;
        }
    }

    /**
     * The database {@code read} returns, or null when reading it fails in any way, a class the application lacks
     * included, so that the application's own failure is reported rather than one from diagnosing it.
     */
    static Database bestEffort(Callable<Database> read) {
        try {
            return read.call();
        } catch (Exception | LinkageError unknown) {
            return null;
        }
    }

    /**
     * The failure for {@code application}'s context failing with {@code error}, or null when no table is missing, or
     * {@code database} is unknown ({@code null}) or not one Hibernate could create the tables in. It leads with what
     * to set: the missing table's details follow in Spring's own failure, which can be long.
     */
    static String limitation(String application, Throwable error, Database database) {
        if (database == null || !database.inMemory() || !database.bootJpa() || !database.generationOff()) return null;
        boolean missing = false;
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable cause = error; cause != null && seen.add(cause); cause = cause.getCause()) {
            missing |= cause instanceof SQLException sql && sql.getSQLState() != null
                && Constants.MISSING_TABLE_STATES.contains(sql.getSQLState());
        }
        if (!missing) return null;
        return application + "'s application context reads a table its in-memory database doesn't have: spring-di "
            + "starts the application without migrations, SQL scripts or Hibernate's schema generation, so the database "
            + "starts empty. To let Hibernate create the tables of the application's entities, set inputs.properties "
            + Constants.SCHEMA_GENERATION_ACTION + " to " + Constants.SCHEMA_GENERATION_CREATE + ".";
    }
}
