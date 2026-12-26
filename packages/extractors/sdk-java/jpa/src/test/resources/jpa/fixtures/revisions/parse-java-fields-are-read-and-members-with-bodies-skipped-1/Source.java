package a.b;
        import static java.util.Map.entry;
        import jakarta.persistence.*;
        @Entity public class Owner<T extends Comparable<T>> extends Base<T> implements Named, Serializable {
            private static final String TABLE = "own" + "ers";
            @Column(name = TABLE) private Map<String, List<Integer>> scores = new HashMap<String, List<Integer>>(), other;
            int counts[], total = compute(1, 2);
            Runnable task = () -> { int ignored = 1; };
            List<String> names = new ArrayList<>() {{ add("x"); }};
            static { int notAField; }
            public Owner(String name) { this.name = name; }
            @Override public <R> R visit(Visitor<R> visitor) throws IOException { return null; }
            record Point(@Column(name = "x") int x, int y) implements Shape {}
            enum Level { LOW, HIGH { int weight() { return 2; } }; int weight() { return 1; } }
            @interface Marker { String value() default "{"; }
        }
// jakarta.persistence
