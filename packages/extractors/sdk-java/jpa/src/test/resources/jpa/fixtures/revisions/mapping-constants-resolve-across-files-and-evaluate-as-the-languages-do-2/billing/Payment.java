package billing;
        import static billing.Tables.*;
        import jakarta.persistence.*;
        @Entity @Table(name = PAYMENTS) class Payment {
            @Id Long id;
            @Column(name = "code_" + (1 + 2), length = WIDTH + 4) String code;
            @Column(name = "v" + 1 + 2) String version;
            @Column(name = "ratio_" + 1.5) String ratio;
            @Column(name = "w" + (0x80000000 + -1)) String wrapped;
            @Column(name = "l" + (WIDE + 1)) String widened;
        }