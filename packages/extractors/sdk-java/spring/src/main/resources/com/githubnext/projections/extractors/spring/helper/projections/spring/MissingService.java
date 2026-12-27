package projections.spring;

import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.UnknownHostException;
import java.nio.channels.UnresolvedAddressException;
import java.sql.SQLException;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;

/**
 * Whether an application context failed to start because a service it connects to while starting is not running.
 * spring-di starts no services, so such an application fails at once with what it needs, instead of with Spring's
 * own failure alone.
 */
final class MissingService {
    private MissingService() {}

    /** What client libraries throw, by simple class name, when their server can't be reached. */
    private static final Set<String> UNREACHABLE = Set.of(
        "CannotGetJdbcConnectionException",
        "DataAccessResourceFailureException",
        "RedisConnectionFailureException",
        "MongoTimeoutException",
        "MongoSocketOpenException",
        "AmqpConnectException");

    /** Hibernate's failure when it could not connect to the database to choose a dialect. */
    private static final String DIALECT = "Unable to determine Dialect without JDBC metadata";

    /** The failure for {@code application}'s context failing with {@code error}, or null when no service is missing. */
    static String limitation(String application, Throwable error) {
        Throwable root = null;
        boolean unreachable = false;
        boolean dialect = false;
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable cause = error; cause != null && seen.add(cause); cause = cause.getCause()) {
            unreachable |= unreachable(cause);
            dialect |= cause.getMessage() != null && cause.getMessage().contains(DIALECT);
            root = cause;
        }
        if (!unreachable && !dialect) return null;
        String detail = root.getClass().getName() + (root.getMessage() != null ? ": " + root.getMessage() : "");
        String remedy = dialect
            ? "Hibernate connects to choose the database's dialect: name it in inputs.properties (spring.jpa.database-platform), "
                + "or activate a profile that uses an embedded database (inputs.profiles)"
            : "Activate a profile that uses an embedded database or other in-process alternatives (inputs.profiles), "
                + "or set inputs.properties to reach a running service";
        return application + "'s application context can't start without a service it connects to while starting ("
            + detail + "). spring-di starts the application without its services: no Docker Compose, migrations or SQL scripts. "
            + remedy + ".";
    }

    private static boolean unreachable(Throwable cause) {
        if (cause instanceof ConnectException || cause instanceof NoRouteToHostException
                || cause instanceof UnknownHostException || cause instanceof UnresolvedAddressException) {
            return true;
        }
        // SQLSTATE class 08 is a connection exception.
        if (cause instanceof SQLException sql && sql.getSQLState() != null && sql.getSQLState().startsWith("08")) return true;
        for (Class<?> type = cause.getClass(); type != null; type = type.getSuperclass()) {
            if (UNREACHABLE.contains(type.getSimpleName())) return true;
        }
        return false;
    }
}
