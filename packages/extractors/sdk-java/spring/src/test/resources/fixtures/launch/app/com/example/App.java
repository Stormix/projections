package com.example;

import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.sql.init.AbstractScriptDatabaseInitializer;

/**
 * An application whose main method names a profile of its own and catches what its run throws, with SQL scripts and a
 * runner.
 */
@SpringBootApplication
public class App {
    public static void main(String[] args) {
        try {
            SpringApplication.run(App.class, "--spring.profiles.active=us");
        } catch (RuntimeException error) {
            System.setProperty("app.caught", error.getClass().getSimpleName());
            throw error;
        }
    }

    /** Changes the database as it is initialized. */
    public static class Scripts extends AbstractScriptDatabaseInitializer {}

    /** Runs once the application has started. */
    public static class Runner implements CommandLineRunner {
        @Override
        public void run(String... args) {
            System.setProperty("app.ran", "true");
        }
    }
}
