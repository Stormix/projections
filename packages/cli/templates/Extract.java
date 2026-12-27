// Extractor for the "{{id}}" projection.
//
// Projections runs this program with Java's source launcher (no build step) and
// reads one extraction from it: the entities and relationships that matter in
// this codebase, as data. `projections help authoring` explains the whole loop.
//
// The starter describes each top-level directory and the kinds of file it
// holds (their extensions): facts about the directory itself, so adding a file
// of a kind it already holds leaves it unchanged. Replace it with the facts
// this projection is about.
//
// It is a pipeline of named stages over a context of its own: READ finds the
// facts and DRAW turns them into entities. READ is where your own code goes.
// It can be plain Java, with nothing of the SDK in it: code that takes what it
// needs and returns what it found, which the stage stores in the context.
//
// Rules: read the examined revision only through the request (request.files(),
// request.readText(path), request.root()), never the network or the clock, so
// the same revision always gives the same extraction. Give items IDs that stay
// stable when unrelated things change ("route:GET /orders", not a list
// position).
//
// request.root() is this projection's project (the directory holding its
// definition) in the examined revision. The definition's paths and inputs are
// relative to it; so are evidence paths.
//
// The Java extractor SDK (com.githubnext.projections.extractor) comes with the
// Projections CLI, which puts it on this program's class path: nothing of it
// needs to be in this repository. Run with Java 17 or newer.

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Graph;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Evidence;
import java.util.List;
import java.util.Map;
import java.util.SortedSet;
import java.util.TreeMap;
import java.util.TreeSet;

public final class Extract {
    private Extract() {}

    /** What the stages share: the request, what READ found, and the graph DRAW draws. */
    static final class Context {
        final Request request;
        /** Each top-level directory, and the extensions of the files it holds. */
        Map<String, SortedSet<String>> directories = new TreeMap<>();
        final Graph graph = new Graph();

        Context(Request request) {
            this.request = request;
        }
    }

    /** Finds the facts: the reader. Replace its body with a call to your own code, and store what it returns. */
    static final Stage<Context> READ = new Stage<>("{{id}}:read", context -> {
        context.directories = topLevelDirectories(context.request.files());
    });

    /** Draws an entity for each fact READ found. */
    static final Stage<Context> DRAW = new Stage<>("{{id}}:draw", context -> {
        context.directories.forEach((name, extensions) -> {
            JsonObject data = new JsonObject();
            data.put("extensions", JsonArray.ofStrings(extensions));
            context.graph.add(new Entity()
                    .id("directory:" + name)
                    .kind("directory")
                    .label(name)
                    .data(data)
                    .evidence(List.of(new Evidence().kind("file").source(name))));
        });
    });

    /** The repository's top-level directories (hidden ones aside), each with the extensions of the files below it. */
    static Map<String, SortedSet<String>> topLevelDirectories(List<String> files) {
        Map<String, SortedSet<String>> directories = new TreeMap<>();
        for (String file : files) {
            int slash = file.indexOf('/');
            if (slash < 0 || file.startsWith(".")) {
                continue;
            }
            SortedSet<String> extensions = directories.computeIfAbsent(file.substring(0, slash), name -> new TreeSet<>());
            String name = file.substring(file.lastIndexOf('/') + 1);
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                extensions.add(name.substring(dot));
            }
        }
        return directories;
    }

    public static void main(String[] args) {
        Extractor.run(request -> {
            Context context = new Context(request);
            new Pipeline<>(READ, DRAW).run(context);
            // In the general graph/v0 schema; a closer one fits better once you know what this projection shows.
            return context.graph.toExtraction("graph/v0");
        });
    }
}
