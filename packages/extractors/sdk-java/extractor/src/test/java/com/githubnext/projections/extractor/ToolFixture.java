package com.githubnext.projections.extractor;

import java.io.File;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** A tool for the tests to run, on every OS, with the JDK that runs them: no shell or {@code printf} needed. */
final class ToolFixture {
    private ToolFixture() {}

    /** {@code print TEXT} writes TEXT to stdout and a line to stderr; {@code exit CODE} exits with CODE; {@code sleep MILLISECONDS}
     * sleeps. */
    public static void main(String[] arguments) {
        if (arguments[0].equals("exit")) {
            System.exit(Integer.parseInt(arguments[1]));
        } else if (arguments[0].equals("sleep")) {
            try {
                Thread.sleep(Long.parseLong(arguments[1]));
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            return;
        }
        PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
        out.print(arguments[1]);
        out.flush();
        System.err.print("warned\n");
        System.err.flush();
    }

    /** The command that runs this fixture with {@code arguments}. */
    static ToolCommand command(String... arguments) {
        Path launcher = Path.of(System.getProperty("java.home"), "bin", ToolPath.windows() ? "java.exe" : "java");
        List<String> classpath = new ArrayList<>();
        for (String entry : System.getProperty("java.class.path").split(File.pathSeparator)) {
            classpath.add(Path.of(entry).toAbsolutePath().toString());
        }
        List<String> argv = new ArrayList<>(List.of("-cp", String.join(File.pathSeparator, classpath)));
        argv.add(ToolFixture.class.getName());
        argv.addAll(List.of(arguments));
        return new ToolCommand(launcher.toString(), argv.toArray(String[]::new));
    }
}
