package projections.spring;

import java.io.File;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;

/**
 * Prints, through {@link ClasspathNames}, each spelling a message can give a messages.properties on this JVM's classpath:
 * the class loader's own resource URLs, a directory's file as a native path, and a jar as a native path and as the
 * {@code jar:} URL {@link Path#toUri()} gives. src/tests.rs runs it with a directory and a jar whose paths contain spaces
 * and characters the class loader encodes differently from {@link Path#toUri()}.
 */
public final class ClasspathNamesCheck {
    public static void main(String[] args) throws Exception {
        ClasspathNames names = ClasspathNames.ofRuntime();
        for (URL url : Collections.list(ClassLoader.getSystemClassLoader().getResources("messages.properties"))) {
            System.out.println(names.apply("URL [" + url + "]"));
            if ("file".equals(url.getProtocol())) System.out.println(names.apply("file [" + Path.of(url.toURI()) + "]"));
        }
        for (String entry : System.getProperty("java.class.path").split(File.pathSeparator)) {
            Path path = Path.of(entry);
            if (Files.isRegularFile(path.resolve("messages.properties"))) {
                System.out.println(names.apply("file [" + path.resolve("messages.properties") + "]"));
            } else if (Files.isRegularFile(path)) {
                System.out.println(names.apply("URL [jar:" + path.toUri() + "!/messages.properties]"));
                System.out.println(names.apply("found " + path));
            }
        }
    }
}
