package projections.spring.launch;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringApplicationHook;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;

/** The two ways {@link Launch#run} runs the application's main method: abandoned once started, or held ({@link Start}). */
final class Runs {
    /** How long a held application may take to close, in seconds, before what was read is returned all the same. */
    private static final long CLOSE_SECONDS = 10;

    /** What a held run's result is until the reader has read the application. */
    private static final Object UNREAD = new Object();

    private Runs() {}

    /** Runs main until the context has started, abandons the run, reads it on this thread and closes it. */
    static <T> T abandoned(Class<?> application, Method main, Map<String, Object> properties, Start start,
            Set<String> untouched, Launch.Reader<T> reader) throws Launch.Failure {
        AtomicReference<ConfigurableApplicationContext> captured = new AtomicReference<>();
        AtomicReference<LaunchBeanFactory> created = new AtomicReference<>();
        SpringApplicationHook hook = springApplication -> {
            prepare(springApplication, start, created);
            return RunListener.of(properties, start, untouched, false, (event, arguments) -> {
                if (event.equals("started")) {
                    ConfigurableApplicationContext context = (ConfigurableApplicationContext) arguments[0];
                    captured.set(context);
                    throw new SpringApplication.AbandonedRunException(context);
                }
            });
        };
        try {
            SpringApplication.withHook(hook, () -> invoke(main));
        } catch (SpringApplication.AbandonedRunException expected) {
            // The context was captured once it started.
        } catch (RuntimeException error) {
            if (captured.get() == null) throw new Launch.ContextFailure(application, unwrapped(error), created.get());
        }
        ConfigurableApplicationContext context = captured.get();
        if (context == null) {
            throw new Launch.Failure(application.getName() + ".main returned without running a SpringApplication; set inputs.mainClass to the class whose main method runs the application");
        }
        Launch.Launched launched = launched(application, context, start, untouched);
        try {
            return reader.read(launched);
        } finally {
            try { context.close(); } catch (RuntimeException ignored) { /* Shutdown failures do not change what was read. */ }
        }
    }

    /**
     * Runs main on a thread of its own until the first application it runs has started, then reads and closes it on
     * that thread, which main may hold a lock on, and holds the run there.
     */
    @SuppressWarnings("unchecked")
    static <T> T held(Class<?> application, Method main, Map<String, Object> properties, Start start,
            Set<String> untouched, Launch.Reader<T> reader) throws Launch.Failure {
        main.setAccessible(true);
        AtomicReference<LaunchBeanFactory> created = new AtomicReference<>();
        AtomicReference<Throwable> failure = new AtomicReference<>();
        CompletableFuture<Object> result = new CompletableFuture<>();
        CompletableFuture<Void> closed = new CompletableFuture<>();
        SpringApplicationHook hook = springApplication -> {
            if (insideAnotherRun()) return null;
            prepare(springApplication, start, created);
            RunListener.firstBeforeConfigData(springApplication, properties);
            return RunListener.of(properties, start, untouched, true, (event, arguments) -> {
                if (event.equals("started")) {
                    ConfigurableApplicationContext context = (ConfigurableApplicationContext) arguments[0];
                    try {
                        result.complete(reader.read(launched(application, context, start, untouched)));
                    } catch (Launch.Failure unreadable) {
                        result.completeExceptionally(unreadable);
                    } catch (Throwable error) {
                        result.completeExceptionally(new Launch.Failure("The application's context can't be read: " + Launch.describe(error), error));
                    }
                    try { context.close(); } catch (Throwable ignored) { /* Closing doesn't change what was read. */ }
                    closed.complete(null);
                    // Held: an exception could make main run the application again, or end this JVM.
                    new CompletableFuture<Void>().join();
                } else if (event.equals("failed")) {
                    failure.set((Throwable) arguments[arguments.length - 1]);
                }
            });
        };
        // Named as java names it: Spring blocks the application's own threads when their names are like this one's.
        Thread thread = new Thread(() -> {
            try {
                SpringApplication.withHook(hook, () -> invoke(main));
            } catch (Throwable error) { // An Error too: the main method's class may fail to initialize.
                failure.compareAndSet(null, error);
            }
            result.complete(UNREAD);
            closed.complete(null);
        }, "main");
        thread.setDaemon(true);
        thread.start();
        Object read;
        try {
            read = result.join();
        } catch (CompletionException error) {
            throw (Launch.Failure) error.getCause();
        } finally {
            closed.completeOnTimeout(null, CLOSE_SECONDS, TimeUnit.SECONDS).join();
        }
        if (read != UNREAD) {
            return (T) read;
        } else if (failure.get() != null) {
            throw new Launch.ContextFailure(application, unwrapped(failure.get()), created.get());
        } else {
            throw new Launch.Failure(application.getName() + ".main ran no SpringApplication that can be read: it runs none, or runs one on another thread or with SpringApplication.from; set inputs.mainClass to the class whose main method runs the application");
        }
    }

    /** Gives a non-web application the launch's bean factory, through a context factory of the launch's own. */
    private static void prepare(SpringApplication springApplication, Start start, AtomicReference<LaunchBeanFactory> created) {
        if (start.keepsWebType()) return;
        springApplication.setApplicationContextFactory(type -> {
            LaunchBeanFactory factory = start.beanFactory().get();
            created.set(factory);
            return new AnnotationConfigApplicationContext(factory);
        });
    }

    /** The started application, failing when it replaced the launch's context factory. */
    private static Launch.Launched launched(Class<?> application, ConfigurableApplicationContext context, Start start,
            Set<String> untouched) throws Launch.Failure {
        if (start.keepsWebType()) {
            return new Launch.Launched(application, context, null, untouched);
        } else if (context.getBeanFactory() instanceof LaunchBeanFactory factory) {
            return new Launch.Launched(application, context, factory, factory.uninitialized());
        } else {
            throw new Launch.Failure("The application replaced Spring Boot's application context factory; " + start.needs());
        }
    }

    /** Runs main, its exceptions unchecked. */
    private static void invoke(Method main) {
        try {
            main.invoke(null, (Object) new String[0]);
        } catch (InvocationTargetException error) {
            if (error.getCause() instanceof RuntimeException runtime) throw runtime;
            throw new IllegalStateException(error.getCause());
        } catch (IllegalAccessException error) {
            throw new IllegalStateException(error);
        }
    }

    /** What failed, without the wrapping {@link #invoke} adds. */
    private static Throwable unwrapped(Throwable error) {
        return error instanceof IllegalStateException && error.getCause() != null ? error.getCause() : error;
    }

    /**
     * Whether a run is starting inside another, as Spring Cloud's bootstrap context does. Spring Boot doesn't always say
     * in time that one is over: it never calls {@code failed} for a run that a listener stops as it starts, and calls it
     * only after the listeners of {@code ApplicationFailedEvent}, one of which may run the application again.
     */
    private static boolean insideAnotherRun() {
        return StackWalker.getInstance(StackWalker.Option.RETAIN_CLASS_REFERENCE).walk(frames -> frames
            .filter(frame -> frame.getDeclaringClass() == SpringApplication.class)
            .mapToInt(frame -> switch (frame.getMethodName()) {
                case "run" -> frame.getMethodType().parameterCount() == 1 ? 1 : 0; // Not the static ones.
                case "handleRunFailure" -> -1; // The run that called it is over.
                default -> 0;
            }).sum()) > 1;
    }
}
