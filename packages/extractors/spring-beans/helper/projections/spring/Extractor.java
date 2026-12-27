package projections.spring;

import java.io.IOException;
import java.io.PrintStream;
import java.lang.reflect.Array;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.springframework.beans.factory.BeanFactoryUtils;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringApplicationHook;
import org.springframework.boot.SpringApplicationRunListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

/**
 * `spring-di`: the application's Spring Boot context, built by its own main method
 * and its own Spring, read from the bean factory.
 *
 * <p>The main method runs under a {@link SpringApplicationHook} (the mechanism Spring
 * Boot's AOT processing uses) that makes the application non-web and eager, records
 * every dependency the bean factory resolves, and abandons the run once the context
 * is refreshed: no web server starts and no runner is called. It writes the bean model
 * ({@link Composition#model}), which the extractor's stages draw.
 */
public final class Extractor {
    private Extractor() {}

    /**
     * The extraction's options. {@code properties} are every property the application starts with, and
     * {@code withoutServices} the defaults among them that keep it from starting or reaching its services.
     */
    record Options(String mainClass, List<Path> classes, Map<String, Object> properties,
            Map<String, Object> withoutServices, List<String> arguments) {}

    public static void main(String[] args) throws Exception {
        PrintStream output = System.out;
        // The application logs to standard output; only the extraction may.
        System.setOut(System.err);
        try {
            Options options = options(args);
            String state = extract(options);
            output.print(state);
            output.flush();
            System.exit(0);
        } catch (Failure failure) {
            // Last, after everything the application wrote, so it survives a stderr cut to its end. One println, so
            // no other thread's output can come between the marker and the diagnosis.
            String separator = System.lineSeparator();
            System.err.println(separator + Constants.FAILURE_MARKER + separator + failure.diagnosis());
            System.err.flush();
            System.exit(1);
        }
    }

    static final class Failure extends Exception {
        Failure(String message, Throwable cause) { super(message, cause); }
        Failure(String message) { super(message); }

        /** The failure's message on one line: the diagnosis the extractor reports. */
        String diagnosis() {
            return Constants.LINE_BREAK.matcher(String.valueOf(getMessage()).strip()).replaceAll(" ");
        }
    }

    static Options options(String[] args) throws IOException {
        String mainClass = null;
        List<Path> classes = new ArrayList<>();
        Map<String, Object> properties = new LinkedHashMap<>();
        Map<String, Object> withoutServices = new LinkedHashMap<>();
        for (int index = 0; index < args.length; index++) {
            switch (args[index]) {
                case "--main-class" -> mainClass = args[++index];
                case "--classes" -> classes.add(Path.of(args[++index]));
                case "--properties" -> read(Path.of(args[++index]), properties);
                case "--without-services" -> read(Path.of(args[++index]), withoutServices);
                default -> throw new IllegalArgumentException("Unknown argument " + args[index]);
            }
        }
        return new Options(mainClass, classes, properties, withoutServices, List.of());
    }

    /** Reads a file of {@code name=value} lines into {@code properties}. */
    private static void read(Path file, Map<String, Object> properties) throws IOException {
        for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            int separator = line.indexOf('=');
            if (separator > 0) properties.put(line.substring(0, separator), line.substring(separator + 1));
        }
    }

    static String extract(Options options) throws Failure {
        System.setProperty("spring.devtools.restart.enabled", "false");
        Class<?> application = MainClass.find(options);
        Method main;
        try {
            main = application.getMethod("main", String[].class);
        } catch (NoSuchMethodException error) {
            throw new Failure(application.getName() + " has no public static main(String[]) method", error);
        }
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("spring.main.web-application-type", "none");
        properties.put("spring.main.lazy-initialization", "false");
        properties.putAll(options.properties());
        // Config data (profile-specific files) is loaded before this hook's listener sees the environment, so the
        // properties are also system properties, which config data reads; the helper's JVM runs nothing else.
        properties.forEach((name, value) -> System.setProperty(name, String.valueOf(value)));
        AtomicReference<ConfigurableApplicationContext> captured = new AtomicReference<>();
        AtomicReference<RecordingBeanFactory> created = new AtomicReference<>();
        // A proxy implements the run listener, so the helper names no type whose package
        // differs between Spring Boot versions (the bootstrap context moved in Spring Boot 4).
        SpringApplicationHook hook = springApplication -> {
            springApplication.setApplicationContextFactory(type -> {
                RecordingBeanFactory factory = new RecordingBeanFactory();
                created.set(factory);
                return new AnnotationConfigApplicationContext(factory);
            });
            return (SpringApplicationRunListener) Proxy.newProxyInstance(Extractor.class.getClassLoader(),
                new Class<?>[] {SpringApplicationRunListener.class}, (proxy, method, arguments) -> {
                    if (method.getName().equals("environmentPrepared")) {
                        ConfigurableEnvironment environment = (ConfigurableEnvironment) arguments[arguments.length - 1];
                        environment.getPropertySources().addFirst(new MapPropertySource("projections", properties));
                    } else if (method.getName().equals("started")) {
                        ConfigurableApplicationContext context = (ConfigurableApplicationContext) arguments[0];
                        captured.set(context);
                        throw new SpringApplication.AbandonedRunException(context);
                    } else if (method.getDeclaringClass() == Object.class) {
                        return switch (method.getName()) {
                            case "equals" -> proxy == arguments[0];
                            case "hashCode" -> System.identityHashCode(proxy);
                            default -> "projections";
                        };
                    }
                    // A method this proxy doesn't handle returns its type's zero value, never null for a primitive.
                    Class<?> returned = method.getReturnType();
                    return returned.isPrimitive() && returned != void.class ? Array.get(Array.newInstance(returned, 1), 0) : null;
                });
        };
        try {
            SpringApplication.withHook(hook, () -> {
                try {
                    main.invoke(null, (Object) new String[0]);
                } catch (InvocationTargetException error) {
                    if (error.getCause() instanceof RuntimeException runtime) throw runtime;
                    throw new IllegalStateException(error.getCause());
                } catch (IllegalAccessException error) {
                    throw new IllegalStateException(error);
                }
            });
        } catch (SpringApplication.AbandonedRunException expected) {
            // The context was captured once it refreshed.
        } catch (RuntimeException error) {
            if (captured.get() == null) {
                Throwable cause = error instanceof IllegalStateException && error.getCause() != null ? error.getCause() : error;
                String missing = MissingService.limitation(application.getName(), cause);
                if (missing == null) {
                    missing = MissingSchema.limitation(application.getName(), cause, database(created.get(), application, options));
                }
                if (missing != null) throw new Failure(missing + " Spring's failure: " + describe(cause), cause);
                throw new Failure("Spring could not build " + application.getName() + "'s application context: " + describe(cause), cause);
            }
        }
        ConfigurableApplicationContext context = captured.get();
        if (context == null) {
            throw new Failure(application.getName() + ".main returned without running a SpringApplication; set inputs.mainClass to the class whose main method runs the application");
        }
        if (!(context.getBeanFactory() instanceof RecordingBeanFactory factory)) {
            throw new Failure("The application replaced Spring Boot's application context factory; spring-di needs its own to record dependency resolution");
        }
        try {
            return Json.write(new Composition(factory, application).model());
        } finally {
            try { context.close(); } catch (RuntimeException ignored) { /* Shutdown failures do not change the composition. */ }
        }
    }

    /**
     * The database {@code application} started with, as {@code factory} built it, for {@link MissingSchema}: null when
     * the factory wasn't created, or reading it fails in any way ({@link MissingSchema#bestEffort}), so that the
     * application's own failure is reported.
     */
    private static MissingSchema.Database database(RecordingBeanFactory factory, Class<?> application, Options options) {
        if (factory == null) return null;
        return MissingSchema.bestEffort(() -> {
            String[] dataSources = factory.getBeanNamesForType(DataSource.class, true, false);
            List<String> urls = Arrays.stream(dataSources).map(factory.dataSourceUrls::get).toList();
            boolean bootDataSources = dataSources.length > 0
                && Arrays.stream(dataSources).allMatch(name -> definedBySpringBoot(factory, name));
            // Off while the property keeps the value spring-di's defaults give it.
            String action = Constants.SCHEMA_GENERATION_ACTION;
            boolean generationOff = options.withoutServices().containsKey(action)
                && Objects.equals(options.properties().get(action), options.withoutServices().get(action));
            return new MissingSchema.Database(urls, bootDataSources, jpa(factory, application).generatesSchema(), generationOff);
        });
    }

    /**
     * {@code factory}'s JPA, for {@link MissingSchema.Jpa}: none when spring-orm isn't on the classpath. An application
     * that excludes Spring Boot's JPA auto-configuration has no entity manager factory, whatever its classpath holds.
     */
    private static MissingSchema.Jpa jpa(RecordingBeanFactory factory, Class<?> application) {
        ClassLoader loader = application.getClassLoader();
        Class<?> type = load(Constants.ENTITY_MANAGER_FACTORY_BEAN, loader);
        if (type == null) return new MissingSchema.Jpa(0, false, false, false);
        String[] factories = factory.getBeanNamesForType(type, true, false);
        boolean bootDefined = Arrays.stream(factories).allMatch(name -> definedBySpringBoot(factory, name));
        // A FactoryBean's names by type carry the & prefix; it was recorded by its bean name.
        boolean bootstrapped = Arrays.stream(factories)
            .allMatch(name -> factory.bootstrapped.contains(BeanFactoryUtils.transformedBeanName(name)));
        boolean customized = Constants.HIBERNATE_PROPERTIES_CUSTOMIZERS.stream()
            .map(name -> load(name, loader))
            .filter(Objects::nonNull)
            .flatMap(customizer -> Arrays.stream(factory.getBeanNamesForType(customizer, true, false)))
            .anyMatch(name -> !definedBySpringBoot(factory, name));
        return new MissingSchema.Jpa(factories.length, bootDefined, bootstrapped, customized);
    }

    /** The class {@code name} from {@code loader}, or null when the application doesn't have it. */
    private static Class<?> load(String name, ClassLoader loader) {
        try {
            return Class.forName(name, false, loader);
        } catch (ClassNotFoundException absent) {
            return null;
        }
    }

    /** Whether the bean {@code name} is defined by Spring Boot's own classes: its auto-configuration's, say. */
    private static boolean definedBySpringBoot(RecordingBeanFactory factory, String name) {
        BeanDefinition definition = factory.getMergedBeanDefinition(name);
        String defining = definition.getBeanClassName();
        if (definition.getFactoryBeanName() != null) {
            Class<?> owner = factory.getType(definition.getFactoryBeanName(), false);
            defining = owner == null ? null : owner.getName();
        }
        return defining != null && defining.startsWith(Constants.SPRING_BOOT_PACKAGE);
    }

    private static String describe(Throwable error) {
        StringBuilder message = new StringBuilder(String.valueOf(error.getMessage()));
        for (Throwable cause = error.getCause(); cause != null && cause != cause.getCause(); cause = cause.getCause()) {
            if (cause.getMessage() != null && !message.toString().contains(cause.getMessage())) message.append(": ").append(cause.getMessage());
        }
        return message.toString();
    }

}
