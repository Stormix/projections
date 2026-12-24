package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonParseException;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;

/** Reading the extractor request: bounded, strict JSON, an object, and one that speaks this protocol. */
final class RequestReader {
    private RequestReader() {}

    /**
     * Whether stdin is a terminal, which sends no request: {@code Console.isTerminal()} says from Java 22, where
     * {@link System#console()} has a console even when it isn't one; before then, there is a console only when it is.
     */
    static boolean interactive() {
        java.io.Console console = System.console();
        if (console == null) {
            return false;
        }
        try {
            return (Boolean) java.io.Console.class.getMethod("isTerminal").invoke(console);
        } catch (ReflectiveOperationException beforeJava22) {
            return true;
        }
    }

    /** The request {@code bytes} hold, checked: JSON, an object, and of this protocol's version. */
    static com.githubnext.projections.extractor.schema.Request message(byte[] bytes) {
        JsonValue value;
        try {
            value = Json.parse(bytes);
        } catch (JsonParseException error) {
            throw new IllegalArgumentException(Words.say(Messages.REQUEST_NOT_JSON, "error", error.getMessage()), error);
        }
        if (!(value instanceof JsonObject request)) {
            throw new IllegalArgumentException(Messages.REQUEST_NOT_OBJECT);
        }
        String protocolVersion = Integer.toString(Contract.PROTOCOL_VERSION);
        if (!request.containsKey("protocolVersion")) {
            throw new IllegalArgumentException(
                    Words.say(Messages.REQUEST_NO_PROTOCOL_VERSION, "protocolVersion", protocolVersion));
        }
        JsonValue version = request.get("protocolVersion");
        // 0.0 and 0e10 are this protocol's too.
        if (!(version instanceof JsonNumber number) || number.bigDecimalValue().signum() != 0) {
            throw new IllegalArgumentException(Words.say(
                    Messages.REQUEST_PROTOCOL_VERSION,
                    "version",
                    Words.quoted(version),
                    "protocolVersion",
                    protocolVersion));
        }
        request.put("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION));
        return com.githubnext.projections.extractor.schema.Request.of(request);
    }

    /** All of {@code input}, failing past the most a request may hold. */
    static byte[] bounded(InputStream input) {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[Limits.READ_CHUNK_BYTES];
        try {
            int read;
            while ((read = input.read(chunk)) > 0) {
                if ((long) buffer.size() + read > Contract.MAX_REQUEST_BYTES) {
                    throw new IllegalArgumentException("The extractor request on stdin is over "
                            + Contract.MAX_REQUEST_BYTES + " bytes, the most it holds");
                }
                buffer.write(chunk, 0, read);
            }
        } catch (IOException unreadable) {
            throw new UncheckedIOException(unreadable);
        }
        return buffer.toByteArray();
    }
}
