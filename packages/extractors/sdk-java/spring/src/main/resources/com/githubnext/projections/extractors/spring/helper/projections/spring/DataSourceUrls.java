package projections.spring;

import java.lang.reflect.Method;
import java.util.Set;
import javax.sql.DataSource;

/**
 * The JDBC URL a {@code DataSource} the application context built connects to, read from the data source itself once
 * its properties are bound: {@code spring.datasource.url}, Spring Boot's embedded database's URL when that is unset,
 * or a pool's own setting such as {@code spring.datasource.hikari.jdbc-url}, whichever it uses. Unknown (null) when it
 * can't be read, or when the data source connects through another that its URL doesn't name.
 */
final class DataSourceUrls {
    private DataSourceUrls() {}

    /** {@code dataSource}'s JDBC URL, or null when unknown. */
    static String of(Object dataSource) {
        return of(dataSource, Constants.UNWRAPPABLE_DATA_SOURCES);
    }

    /** {@link #of(Object)}, unwrapping the data sources named in {@code unwrappable} to read the one each wraps. */
    static String of(Object dataSource, Set<String> unwrappable) {
        try {
            if (connectsThroughAnother(dataSource)) return null;
            String url = byGetter(dataSource);
            if (url == null && dataSource instanceof DataSource wrapper && unwrappable.contains(dataSource.getClass().getName())) {
                DataSource wrapped = wrapper.unwrap(DataSource.class);
                if (wrapped != dataSource) return of(wrapped, Set.of());
            }
            return url;
        } catch (Exception | LinkageError unreadable) {
            return null;
        }
    }

    /** Whether {@code dataSource} reports, by {@link Constants#DATA_SOURCE_OVERRIDE_GETTERS}, a data source of its own. */
    private static boolean connectsThroughAnother(Object dataSource) throws ReflectiveOperationException {
        for (String getter : Constants.DATA_SOURCE_OVERRIDE_GETTERS) {
            Method method = getter(dataSource, getter);
            if (method != null && method.invoke(dataSource) != null) return true;
        }
        return false;
    }

    /** The URL by the first getter of {@link Constants#DATA_SOURCE_URL_GETTERS} that {@code dataSource} has, or null. */
    private static String byGetter(Object dataSource) throws ReflectiveOperationException {
        for (String getter : Constants.DATA_SOURCE_URL_GETTERS) {
            Method method = getter(dataSource, getter);
            if (method != null && method.getReturnType() == String.class) return (String) method.invoke(dataSource);
        }
        return null;
    }

    /** {@code dataSource}'s public getter {@code name}, or null when it has none. */
    private static Method getter(Object dataSource, String name) {
        try {
            return dataSource.getClass().getMethod(name);
        } catch (NoSuchMethodException absent) {
            return null;
        }
    }
}
