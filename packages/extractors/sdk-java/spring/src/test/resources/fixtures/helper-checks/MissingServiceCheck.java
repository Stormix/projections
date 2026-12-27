package projections.spring;

import java.net.ConnectException;
import java.sql.SQLException;

/**
 * Prints, through {@link MissingService}, the failure for application contexts that failed as Spring reports them: a
 * refused connection, a JDBC driver's connection failure (SQLSTATE 08S01), Hibernate unable to choose a dialect, and
 * a failure that needs no service. src/tests.rs runs it.
 */
public final class MissingServiceCheck {
    public static void main(String[] args) {
        Exception refused = new IllegalStateException("Error creating bean with name 'ownerRepository'",
            new RuntimeException("Failed to obtain JDBC Connection", new ConnectException("Connection refused")));
        Exception driver = new RuntimeException("Error creating bean with name 'dataSourceScriptDatabaseInitializer'",
            new SQLException("Communications link failure", "08S01"));
        Exception dialect = new RuntimeException("Error creating bean with name 'entityManagerFactory'",
            new RuntimeException("Unable to determine Dialect without JDBC metadata (please set 'jakarta.persistence.jdbc.url' for common cases or 'hibernate.dialect' when a custom Dialect implementation must be provided)"));
        Exception unrelated = new RuntimeException("Error creating bean with name 'ordersService'",
            new IllegalArgumentException("No qualifying bean of type 'PaymentGateway'"));
        for (Exception error : new Exception[] {refused, driver, dialect, unrelated}) {
            System.out.println(MissingService.limitation("com.example.App", error));
        }
    }
}
