package projections.spring.launch;

import java.lang.reflect.Array;
import java.lang.reflect.Proxy;
import java.util.Map;
import java.util.Set;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringApplicationRunListener;
import org.springframework.boot.context.event.ApplicationEnvironmentPreparedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.LifecycleProcessor;
import org.springframework.context.support.AbstractApplicationContext;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

/** The listener of a launched run: the properties first in its environment, and {@link Start} applied once it's loaded. */
final class RunListener {
    private RunListener() {}

    /**
     * Puts the properties first as the environment is prepared, before Spring Boot reads the configuration files, as a
     * property may name a profile that main's own arguments name otherwise; then once more after every other listener,
     * as one may put its own first, and Spring Boot reads spring.main's right after. The run listener's
     * {@code environmentPrepared} comes after the configuration files are read.
     */
    static void firstBeforeConfigData(SpringApplication application, Map<String, Object> properties) {
        MapPropertySource source = new MapPropertySource("projections", properties);
        application.addListeners(
            new PropertiesFirst(source, Ordered.HIGHEST_PRECEDENCE), new PropertiesFirst(source, Ordered.LOWEST_PRECEDENCE));
    }

    private record PropertiesFirst(MapPropertySource properties, int order)
            implements ApplicationListener<ApplicationEnvironmentPreparedEvent>, Ordered {
        @Override
        public void onApplicationEvent(ApplicationEnvironmentPreparedEvent event) {
            event.getEnvironment().getPropertySources().addFirst(properties);
        }

        @Override
        public int getOrder() {
            return order;
        }
    }

    /** What a listener does on its run's {@code event}, beside what every launch's listener does. */
    @FunctionalInterface
    interface Events {
        void on(String event, Object[] arguments);
    }

    /**
     * The run's listener: it puts the properties first in the environment, and once the context is loaded applies
     * {@code start}. A proxy implements it, so the helper names no type whose package differs between Spring Boot
     * versions (the bootstrap context moved in Spring Boot 4).
     */
    static SpringApplicationRunListener of(Map<String, Object> properties, Start start, Set<String> untouched,
            boolean propertiesAgain, Events events) {
        return (SpringApplicationRunListener) Proxy.newProxyInstance(RunListener.class.getClassLoader(),
            new Class<?>[] {SpringApplicationRunListener.class}, (proxy, method, arguments) -> {
                if (method.getDeclaringClass() == Object.class) {
                    return switch (method.getName()) {
                        case "equals" -> proxy == arguments[0];
                        case "hashCode" -> System.identityHashCode(proxy);
                        default -> "projections";
                    };
                } else if (method.getName().equals("environmentPrepared")) {
                    ConfigurableEnvironment environment = (ConfigurableEnvironment) arguments[arguments.length - 1];
                    environment.getPropertySources().addFirst(new MapPropertySource("projections", properties));
                } else if (method.getName().equals("contextLoaded")) {
                    loaded((ConfigurableApplicationContext) arguments[0], properties, start, untouched, propertiesAgain);
                } else {
                    events.on(method.getName(), arguments);
                }
                // A method this proxy doesn't handle returns its type's zero value, never null for a primitive.
                Class<?> returned = method.getReturnType();
                return returned.isPrimitive() && returned != void.class ? Array.get(Array.newInstance(returned, 1), 0) : null;
            });
    }

    /** Applies {@code start} to the loaded context, before it is refreshed. */
    private static void loaded(ConfigurableApplicationContext context, Map<String, Object> properties, Start start,
            Set<String> untouched, boolean propertiesAgain) {
        if (propertiesAgain) {
            // Again: an initializer of the application's, or a listener, may have put its own first since.
            context.getEnvironment().getPropertySources().addFirst(new MapPropertySource("projections", properties));
        }
        if (start.keepsWebType()) context.getBeanFactory().addBeanPostProcessor(Databases.untouched(untouched));
        if (start.lifecycleProcessor() != null) {
            LifecycleProcessor processor = start.lifecycleProcessor().apply(context);
            // Registered right away, it would give way to a bean definition of that name. Once this post-processor is
            // called, every bean is defined.
            context.addBeanFactoryPostProcessor(beans -> beans.registerSingleton(
                AbstractApplicationContext.LIFECYCLE_PROCESSOR_BEAN_NAME, processor));
        }
        if (start.onContextLoaded() != null) start.onContextLoaded().accept(context);
    }

}
