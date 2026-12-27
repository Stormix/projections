package projections.spring;

import java.io.PrintWriter;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.logging.Logger;
import javax.sql.DataSource;

/**
 * Prints, through {@link MissingSchema} and {@link DataSourceUrls}, the failure for application contexts that failed as
 * Spring reports them. src/tests.rs runs it and names each case.
 */
public final class MissingSchemaCheck {
    /** A HikariCP-like pool, whose URL is its own setting ({@code spring.datasource.hikari.jdbc-url}). */
    public static final class Pool {
        private final String url;
        Pool(String url) { this.url = url; }
        public String getJdbcUrl() { return url; }
    }

    /** A data source named by {@code getUrl}, as the Tomcat and Commons DBCP pools are. */
    public static final class Simple {
        public String getUrl() { return "jdbc:derby:memory:trading"; }
    }

    /** A HikariCP-like pool connecting through a data source class of its own, which takes precedence over its URL. */
    public static final class Delegating {
        public String getJdbcUrl() { return "jdbc:h2:mem:trading"; }
        public String getDataSourceClassName() { return "org.postgresql.ds.PGSimpleDataSource"; }
    }

    /** A data source wrapping another without a URL getter, as Spring's embedded database does. */
    public static final class Wrapper implements DataSource {
        private final Simple wrapped = new Simple();
        public Connection getConnection() { throw new UnsupportedOperationException("connects"); }
        public Connection getConnection(String user, String password) { throw new UnsupportedOperationException("connects"); }
        public PrintWriter getLogWriter() { return null; }
        public void setLogWriter(PrintWriter out) {}
        public void setLoginTimeout(int seconds) {}
        public int getLoginTimeout() { return 0; }
        public Logger getParentLogger() { return null; }
        public <T> T unwrap(Class<T> type) { return type.cast(new SimpleDataSource()); }
        public boolean isWrapperFor(Class<?> type) { return true; }
    }

    /** The data source {@link Wrapper} wraps: Spring's SimpleDriverDataSource, named by {@code getUrl}. */
    public static final class SimpleDataSource implements DataSource {
        public String getUrl() { return "jdbc:h2:mem:embedded"; }
        public Connection getConnection() { throw new UnsupportedOperationException("connects"); }
        public Connection getConnection(String user, String password) { throw new UnsupportedOperationException("connects"); }
        public PrintWriter getLogWriter() { return null; }
        public void setLogWriter(PrintWriter out) {}
        public void setLoginTimeout(int seconds) {}
        public int getLoginTimeout() { return 0; }
        public Logger getParentLogger() { return null; }
        public <T> T unwrap(Class<T> type) { return type.cast(this); }
        public boolean isWrapperFor(Class<?> type) { return false; }
    }

    /** A data source whose URL getter throws. */
    public static final class Broken {
        public String getJdbcUrl() { throw new IllegalStateException("not configured"); }
    }

    static MissingSchema.Database inMemory(String... urls) {
        return new MissingSchema.Database(Arrays.asList(urls), true, true, true);
    }

    public static void main(String[] args) {
        Exception empty = new IllegalStateException("Error creating bean with name 'singleUserInitializer'",
            new RuntimeException("could not prepare statement",
                new SQLException("Table \"USERS\" not found (this database is empty);\nSQL statement:\nselect count(*) from users", "42S04", 42104)));
        Exception derby = new RuntimeException("Error creating bean with name 'singleUserInitializer'",
            new SQLException("Table/View 'USERS' does not exist.", "42X05", 20000));
        Exception hsqldb = new RuntimeException("Error creating bean with name 'singleUserInitializer'",
            new SQLException("user lacks privilege or object not found: USERS", "42501", -5501));
        Exception unrelated = new RuntimeException("Error creating bean with name 'ordersService'",
            new IllegalArgumentException("No qualifying bean of type 'PaymentGateway'"));
        String h2 = "jdbc:h2:mem:trading;MODE=PostgreSQL";
        Object[][] cases = {
            // The advice: H2, Spring Boot's embedded database (its generated URL) and Derby.
            {empty, inMemory(h2)},
            {empty, inMemory("jdbc:h2:mem:4d1c8a52-6f0e-4a3e-9d6e-1b2c3d4e5f60")},
            {derby, inMemory("jdbc:derby:memory:trading;create=true")},
            // Spring's own failure: the application's own DataSource, a file-backed database the pool connects to
            // whatever spring.datasource.url says, a data source whose URL is unknown, two of which one isn't in memory,
            // none at all, JPA that isn't Spring Boot's (excluded, or the application's own entity manager factory),
            // schema generation already on, a database that couldn't be read, HSQLDB, and a failure that misses no table.
            {empty, new MissingSchema.Database(List.of(h2), false, true, true)},
            {empty, inMemory("jdbc:h2:file:./trading")},
            {empty, inMemory((String) null)},
            {empty, inMemory(h2, "jdbc:postgresql://localhost:5432/trading")},
            {empty, inMemory()},
            {empty, new MissingSchema.Database(List.of(h2), true, false, true)},
            {empty, new MissingSchema.Database(List.of(h2), true, true, false)},
            {empty, null},
            {hsqldb, inMemory("jdbc:hsqldb:mem:trading")},
            {unrelated, inMemory(h2)},
        };
        for (Object[] each : cases) {
            System.out.println(MissingSchema.limitation("com.example.App", (Exception) each[0], (MissingSchema.Database) each[1]));
        }
        // Reading the database is best-effort: a class the application lacks, or any other failure, is no database.
        System.out.println(MissingSchema.bestEffort(() -> { throw new NoClassDefFoundError("org/springframework/orm/jpa/JpaVendorAdapter"); }));
        System.out.println(MissingSchema.bestEffort(() -> { throw new IllegalArgumentException("Could not resolve placeholder 'DATABASE_URL'"); }));
        // The URL a data source was built with, by its own getter.
        System.out.println(DataSourceUrls.of(new Pool("jdbc:h2:file:./trading")));
        System.out.println(DataSourceUrls.of(new Simple()));
        System.out.println(DataSourceUrls.of(new Broken()));
        System.out.println(DataSourceUrls.of(new Object()));
        // A pool whose own data source class takes precedence over its URL; a wrapper unwrapped only when it is known.
        System.out.println(DataSourceUrls.of(new Delegating()));
        System.out.println(DataSourceUrls.of(new Wrapper(), Set.of(Wrapper.class.getName())));
        System.out.println(DataSourceUrls.of(new Wrapper(), Set.of()));
        // JPA that generates the schema: Spring Boot's own, started, and not customized; then none, the application's
        // own, not started before the failure (a bean that queried the database first), and customized.
        for (MissingSchema.Jpa jpa : new MissingSchema.Jpa[] {
                new MissingSchema.Jpa(1, true, true, false), new MissingSchema.Jpa(0, true, true, false),
                new MissingSchema.Jpa(1, false, true, false), new MissingSchema.Jpa(1, true, false, false),
                new MissingSchema.Jpa(1, true, true, true)}) {
            System.out.println(jpa.generatesSchema());
        }
    }
}
