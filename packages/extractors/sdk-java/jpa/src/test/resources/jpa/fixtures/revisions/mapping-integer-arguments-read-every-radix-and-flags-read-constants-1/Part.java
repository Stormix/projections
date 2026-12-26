
        import jakarta.persistence.*;
        @Entity class Part {
            static final boolean REQUIRED = false;
            static final boolean UNIQUE = true;
            @Id Long id;
            @Column(length = 0x100) String hex;
            @Column(length = 010) String octal;
            @Column(length = 0b11) String binary;
            @Column(length = 1_000, nullable = REQUIRED, unique = UNIQUE) String decimal;
            @ManyToOne(optional = REQUIRED) Part parent;
        }