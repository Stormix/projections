package projections.spring.launch;

import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.LifecycleProcessor;

/**
 * How {@link Launch#run} starts the application. {@link #defaults()} is spring-di's start: the application isn't a web
 * application, its bean factory is a {@link LaunchBeanFactory}, and the run is abandoned once the context has started.
 * Each method returns a new start with one thing changed.
 */
public final class Start {
    private final boolean keepsWebType;
    private final boolean holds;
    private final Supplier<? extends LaunchBeanFactory> beanFactory;
    private final String needs;
    private final Function<ConfigurableApplicationContext, ? extends LifecycleProcessor> lifecycleProcessor;
    private final Consumer<ConfigurableApplicationContext> onContextLoaded;

    private Start(boolean keepsWebType, boolean holds, Supplier<? extends LaunchBeanFactory> beanFactory, String needs,
            Function<ConfigurableApplicationContext, ? extends LifecycleProcessor> lifecycleProcessor,
            Consumer<ConfigurableApplicationContext> onContextLoaded) {
        this.keepsWebType = keepsWebType;
        this.holds = holds;
        this.beanFactory = beanFactory;
        this.needs = needs;
        this.lifecycleProcessor = lifecycleProcessor;
        this.onContextLoaded = onContextLoaded;
    }

    /**
     * spring-di's start: {@code spring.main.web-application-type} is {@code none} and the context a non-web one over a
     * {@link LaunchBeanFactory}, and the run is abandoned once the context has started, so no runner is called.
     */
    public static Start defaults() {
        return new Start(false, false, LaunchBeanFactory::new,
            "Projections needs its own to start it without its migrations or SQL scripts", null, null);
    }

    /**
     * The application keeps its own web application type (a Spring MVC application stays a servlet one), and so the
     * bean factory Spring makes for it: the beans that change a database are left uninitialized by a post-processor
     * ({@link Databases#untouched}) instead, and {@link Launch.Launched#factory} is null.
     */
    public Start keepingWebType() {
        return new Start(true, holds, null, null, lifecycleProcessor, onContextLoaded);
    }

    /**
     * The run is held once the context has started, rather than abandoned with an exception, which a main method may
     * catch to start again or to exit. Main runs on a thread of its own named {@code main}, as its class need not be
     * public; only the first application it runs is read, not one that starts inside it; the reader is called on that
     * thread, which then closes the context and never returns, so the helper ends the JVM ({@link Launch#main} does).
     * The properties are put first before Spring Boot reads the configuration files (so a profile they name wins over
     * one main's own arguments name), after every other listener, and again once the context is loaded; the shutdown
     * hook isn't registered.
     */
    public Start holding() {
        return new Start(keepsWebType, true, beanFactory, needs, lifecycleProcessor, onContextLoaded);
    }

    /**
     * The non-web context's bean factory: a {@link LaunchBeanFactory} that reads more, such as spring-di's, which
     * records each dependency it resolves. {@code needs} finishes the failure of an application that replaced Spring
     * Boot's context factory, so another bean factory was used: what needs this one, and why.
     *
     * @throws IllegalStateException the application keeps its web type, and so Spring's own bean factory
     */
    public Start beanFactory(Supplier<? extends LaunchBeanFactory> factory, String needs) {
        if (keepsWebType) throw new IllegalStateException("An application that keeps its web type keeps Spring's bean factory");
        return new Start(false, holds, Objects.requireNonNull(factory), Objects.requireNonNull(needs), lifecycleProcessor,
            onContextLoaded);
    }

    /**
     * The lifecycle processor the context uses in place of Spring's or the application's own, made for the context once
     * it is loaded: one that starts nothing keeps Spring from starting web servers and message listeners.
     */
    public Start lifecycleProcessor(Function<ConfigurableApplicationContext, ? extends LifecycleProcessor> processor) {
        return new Start(keepsWebType, holds, beanFactory, needs, Objects.requireNonNull(processor), onContextLoaded);
    }

    /** Called with the context once it is loaded and before it is refreshed: to add bean post-processors, say. */
    public Start onContextLoaded(Consumer<ConfigurableApplicationContext> callback) {
        return new Start(keepsWebType, holds, beanFactory, needs, lifecycleProcessor, Objects.requireNonNull(callback));
    }

    boolean keepsWebType() {
        return keepsWebType;
    }

    boolean holds() {
        return holds;
    }

    Supplier<? extends LaunchBeanFactory> beanFactory() {
        return beanFactory;
    }

    String needs() {
        return needs;
    }

    Function<ConfigurableApplicationContext, ? extends LifecycleProcessor> lifecycleProcessor() {
        return lifecycleProcessor;
    }

    Consumer<ConfigurableApplicationContext> onContextLoaded() {
        return onContextLoaded;
    }
}
