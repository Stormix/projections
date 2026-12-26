@Table(name = "t", indexes = { @Index(columnList = "a, b DESC"), @jakarta.persistence.Index(columnList = "c") },
                 uniqueConstraints = @UniqueConstraint(columnNames = {"a", "b"}))
           @Other(Owner.class) @Size(min = -1, max = 0x10) @Flags({true, false})
           class T {}
// jakarta.persistence
