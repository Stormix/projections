package projections.spring;

import java.lang.reflect.Executable;
import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.Arrays;
import java.util.stream.Collectors;

/**
 * What identifies a dependency among its bean's: a field by its name, and a constructor, factory-method or method
 * parameter by the type it requests and its occurrence among its executable's parameters requesting that type ("#2"
 * for the second), never its position. So inserting a parameter (into a base class's constructor many beans inherit,
 * say) adds one dependency rather than shifting every later one, and the position is no part of the dependency either.
 */
final class DependencyPoints {
    private DependencyPoints() {}

    /** The parameter at {@code index}'s requested type, with its occurrence after the first. */
    static String requested(Executable executable, int index) {
        Parameter[] parameters = executable.getParameters();
        String type = parameters[index].getParameterizedType().getTypeName();
        int occurrence = 1;
        for (int earlier = 0; earlier < index; earlier++) {
            if (parameters[earlier].getParameterizedType().getTypeName().equals(type)) occurrence++;
        }
        return occurrence == 1 ? type : type + "#" + occurrence;
    }

    /**
     * An injection method's name, and when its class or a superclass declares another method of that name (an
     * overload), its parameter types too, so two overloads' parameters never share a point: {@code configure}, or
     * {@code configure(java.lang.String,com.example.Repository)}.
     */
    static String method(Method method) {
        long named = 0;
        for (Class<?> type = method.getDeclaringClass(); type != null && type != Object.class; type = type.getSuperclass()) {
            named += Arrays.stream(type.getDeclaredMethods()).filter(other -> other.getName().equals(method.getName()) && !other.isBridge()).count();
        }
        if (named <= 1) return method.getName();
        return method.getName() + Arrays.stream(method.getParameters())
            .map(parameter -> parameter.getParameterizedType().getTypeName())
            .collect(Collectors.joining(",", "(", ")"));
    }

    /**
     * Whether an executable is the bean's factory method: the same name and parameter types, so an overload of it (an
     * {@code @Autowired} method of the same name) is not, and a proxy class's override of it is.
     */
    static boolean same(Executable executable, Method factoryMethod) {
        return factoryMethod != null && executable instanceof Method
            && executable.getName().equals(factoryMethod.getName())
            && Arrays.equals(executable.getParameterTypes(), factoryMethod.getParameterTypes());
    }

    /**
     * A parameter's name when the class was compiled with it ({@code -parameters}), else none: reflection's own
     * {@code arg0}, {@code arg1} are positions, which an inserted parameter would shift.
     */
    static String name(Parameter parameter) {
        return parameter.isNamePresent() ? parameter.getName() : null;
    }
}
