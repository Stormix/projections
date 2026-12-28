package org.springframework.boot;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.boot.context.event.ApplicationEnvironmentPreparedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.support.AbstractApplicationContext;
import org.springframework.core.Ordered;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;

/**
 * Stand-in: runs as Spring Boot does, in order: the hook's listener, the environment (main's arguments first in it),
 * its listeners by order, the configuration files read at Spring Boot's order (which sets the active profiles), the run
 * listener's environmentPrepared, the context for the web type the environment binds (servlet unless
 * spring.main.web-application-type says otherwise), its refresh, started, then the runners.
 */
public class SpringApplication {
    private static final ThreadLocal<SpringApplicationHook> HOOK = new ThreadLocal<>();

    private final List<Class<?>> sources;
    private ApplicationContextFactory contextFactory = ApplicationContextFactory.DEFAULT;
    private final List<ApplicationListener<?>> listeners = new ArrayList<>(List.of(new ConfigData()));

    public SpringApplication(Class<?>... sources) {
        this.sources = List.of(sources);
    }

    public static ConfigurableApplicationContext run(Class<?> source, String... args) {
        return new SpringApplication(source).run(args);
    }

    public static void withHook(SpringApplicationHook hook, Runnable action) {
        HOOK.set(hook);
        try {
            action.run();
        } finally {
            HOOK.remove();
        }
    }

    public void addListeners(ApplicationListener<?>... added) {
        listeners.addAll(List.of(added));
    }

    public void setApplicationContextFactory(ApplicationContextFactory factory) {
        contextFactory = factory;
    }

    public ConfigurableApplicationContext run(String... args) {
        SpringApplicationHook hook = HOOK.get();
        SpringApplicationRunListener listener = hook == null ? null : hook.getRunListener(this);
        if (listener == null) listener = new SpringApplicationRunListener() {};
        StandardEnvironment environment = new StandardEnvironment();
        Map<String, Object> arguments = new LinkedHashMap<>();
        for (String argument : args) {
            int equals = argument.indexOf('=');
            if (argument.startsWith("--") && equals > 0) arguments.put(argument.substring(2, equals), argument.substring(equals + 1));
        }
        environment.getPropertySources().addFirst(new MapPropertySource("commandLineArgs", arguments));
        ApplicationEnvironmentPreparedEvent event = new ApplicationEnvironmentPreparedEvent(environment);
        List<ApplicationListener<?>> ordered = new ArrayList<>(listeners);
        ordered.sort(Comparator.comparingInt(each -> each instanceof Ordered order ? order.getOrder() : Ordered.LOWEST_PRECEDENCE));
        for (ApplicationListener<?> each : ordered) {
            @SuppressWarnings("unchecked")
            ApplicationListener<ApplicationEnvironmentPreparedEvent> prepared = (ApplicationListener<ApplicationEnvironmentPreparedEvent>) each;
            prepared.onApplicationEvent(event);
        }
        listener.environmentPrepared(null, environment);
        String type = environment.getProperty("spring.main.web-application-type");
        AbstractApplicationContext context = (AbstractApplicationContext) contextFactory.create(
                type == null ? WebApplicationType.SERVLET : WebApplicationType.valueOf(type.toUpperCase()));
        context.setEnvironment(environment);
        context.register(sources);
        listener.contextLoaded(context);
        try {
            context.refresh();
        } catch (RuntimeException error) {
            listener.failed(context, error);
            throw error;
        }
        listener.started(context, Duration.ZERO);
        for (String name : context.getBeanFactory().getBeanDefinitionNames()) {
            if (context.getBeanFactory().getSingleton(name) instanceof CommandLineRunner runner) runner.run(args);
        }
        return context;
    }

    /** Stand-in: reads the configuration files, which settles the active profiles. */
    private static final class ConfigData implements ApplicationListener<ApplicationEnvironmentPreparedEvent>, Ordered {
        @Override
        public void onApplicationEvent(ApplicationEnvironmentPreparedEvent event) {
            String profiles = event.getEnvironment().getProperty("spring.profiles.active");
            event.getEnvironment().setActiveProfiles(profiles == null ? new String[0] : profiles.split(","));
        }

        @Override
        public int getOrder() {
            return Ordered.HIGHEST_PRECEDENCE + 10;
        }
    }

    /** Stand-in: ends a run a listener abandons. */
    public static class AbandonedRunException extends RuntimeException {
        public AbandonedRunException(ConfigurableApplicationContext context) {
            super("abandoned");
        }
    }
}
