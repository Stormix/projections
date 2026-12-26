
        import org.hibernate.annotations.*;
        import jakarta.validation.constraints.*;
        import jakarta.persistence.*;
        @Entity class Item {
            @Id Long id;
            @NotNull String name;
            @Formula("price * 2") Long doubled;
            @ColumnDefault("1") Integer quantity;
            @NotNull @ManyToOne Item parent;
        }