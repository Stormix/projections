---
section: fixes
---

- **`spring-di` finds a build wrapper at the repository's root for a definition whose project is a subdirectory** (#1819). The search for `gradlew` or `mvnw` stopped at the definition's project and fell back to `gradle` or `mvn` on PATH; it now continues up to the repository's root, and never above it.
- **`spring-di` refuses an `inputs.properties` name or value holding a carriage return** (#1819), as it already refused a line feed: the helper reads the properties one per line, so a carriage return would have started a property of its own.
- **`spring-di`'s Gradle init script gives every project a build directory of its own** (#1819): projects such as `:api:client` and `:api_client` shared one, so one's output could overwrite the other's.
