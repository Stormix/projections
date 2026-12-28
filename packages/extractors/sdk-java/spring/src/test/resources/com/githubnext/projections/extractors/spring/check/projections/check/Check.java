package projections.check;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.LifecycleProcessor;
import org.springframework.web.context.WebApplicationContext;
import projections.spring.launch.Launch;
import projections.spring.launch.Start;

/**
 * A second extractor's helper, through the shared launch: it starts the application as its own argument says
 * ({@code abandon}, spring-di's start, or {@code hold}, which keeps the web type and holds the run, as spring-routes
 * does) and writes {@code name=value} lines of how it started.
 */
public final class Check {
    private Check() {}

    public static void main(String[] args) throws IOException {
        Launch.main(args, options -> {
            Start start = options.arguments().equals(List.of("hold"))
                    ? Start.defaults().keepingWebType().holding()
                            .lifecycleProcessor(context -> new NothingStarts())
                            .onContextLoaded(context -> System.setProperty("check.loaded", "true"))
                    : Start.defaults();
            return Launch.run(options, start, launched -> {
                ConfigurableApplicationContext context = launched.context();
                Map<String, String> read = new TreeMap<>();
                read.put("application", launched.application().getName());
                read.put("web", context instanceof WebApplicationContext ? "servlet" : "none");
                read.put("thread", Thread.currentThread().getName());
                read.put("active", String.valueOf(context.isActive()));
                read.put("greeting", String.valueOf(context.getEnvironment().getProperty("app.greeting")));
                read.put("profiles", String.join(",", context.getEnvironment().getActiveProfiles()));
                read.put("uninitialized", String.join(",", launched.uninitialized()));
                read.put("factory", launched.factory() == null ? "spring" : "launch");
                read.put("arguments", String.join(",", options.arguments()));
                for (String property : List.of("stand-in.migrated", "stand-in.server", "app.ran", "app.caught", "check.loaded")) {
                    read.put(property, String.valueOf(System.getProperty(property)));
                }
                StringBuilder lines = new StringBuilder();
                read.forEach((name, value) -> lines.append(name).append('=').append(value).append('\n'));
                return lines.toString();
            });
        });
    }

    /** Starts nothing: no web server. */
    private static final class NothingStarts implements LifecycleProcessor {
        @Override
        public void onRefresh() {}

        @Override
        public void onClose() {}

        @Override
        public void start() {}

        @Override
        public void stop() {}

        @Override
        public boolean isRunning() {
            return false;
        }
    }
}
