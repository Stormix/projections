package projections.spring;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

/**
 * Prints, through {@link DependencyPoints}, what identifies each constructor parameter of a class before and after a
 * parameter is inserted before the others: src/tests.rs checks that the insertion is the only new one, and that a type
 * requested again is its second occurrence; then each overload of an injection method, named with its parameter types
 * so the overloads' points differ, a method no other shares named alone; then a parameter's name, none here since the
 * check is compiled without {@code -parameters}; then that a factory method is itself, and its overload is not.
 */
public final class DependencyPointsCheck {
    static final class Repository {}
    static final class Gateway {}
    static final class Audit {}
    static final class Before {
        Before(Repository repository, Gateway payments, Repository archive, List<Gateway> all) {}
    }
    static final class After {
        After(Audit audit, Repository repository, Gateway payments, Repository archive, List<Gateway> all) {}
    }

    static final class Configured {
        void configure(Repository repository) {}
        void configure(String name, Repository repository) {}
        void start(Repository repository) {}
    }

    public static void main(String[] args) {
        for (Class<?> type : List.of(Before.class, After.class)) {
            Constructor<?> constructor = type.getDeclaredConstructors()[0];
            StringBuilder line = new StringBuilder();
            for (int index = 0; index < constructor.getParameterCount(); index++) {
                if (index > 0) line.append(' ');
                line.append(DependencyPoints.requested(constructor, index).replace("projections.spring.DependencyPointsCheck$", ""));
            }
            System.out.println(line);
        }
        Arrays.stream(Configured.class.getDeclaredMethods())
            .sorted(Comparator.comparing(Method::toGenericString))
            .forEach(method -> System.out.println(DependencyPoints.method(method).replace("projections.spring.DependencyPointsCheck$", "")));
        System.out.println(DependencyPoints.name(Before.class.getDeclaredConstructors()[0].getParameters()[0]));
        Method[] configure = Arrays.stream(Configured.class.getDeclaredMethods())
            .filter(method -> method.getName().equals("configure"))
            .sorted(Comparator.comparingInt(Method::getParameterCount))
            .toArray(Method[]::new);
        System.out.println(DependencyPoints.same(configure[0], configure[0]) + " " + DependencyPoints.same(configure[1], configure[0]));
    }
}
