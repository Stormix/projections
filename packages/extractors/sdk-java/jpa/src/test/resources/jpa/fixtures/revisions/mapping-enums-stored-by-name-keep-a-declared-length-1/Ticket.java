
        import jakarta.persistence.*;
        enum Status { OPEN, CLOSED }
        @Entity class Ticket {
            @Id Long id;
            @Enumerated(EnumType.STRING) @Column(length = 12) Status status;
            @Enumerated(EnumType.STRING) Status previous;
            @Column(length = 12) Status ordinal;
        }