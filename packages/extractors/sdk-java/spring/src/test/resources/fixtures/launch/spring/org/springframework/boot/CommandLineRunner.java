package org.springframework.boot;

/** Stand-in: a runner, called once the application has started. */
public interface CommandLineRunner {
    void run(String... args);
}
