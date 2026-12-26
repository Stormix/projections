
        import jakarta.persistence.*;
        @Entity class Badge { @Id Long id; }
        @Entity class Person { @Id Long id; @OneToOne(mappedBy = "") Badge badge; }
        @IdClass(Key.class) @Entity @Inheritance(strategy = InheritanceType.JOINED) class Shape { @Id String a; @Id int b; }
        @Entity
        @PrimaryKeyJoinColumns(value = {
            @PrimaryKeyJoinColumn(name = "b_fk", referencedColumnName = "b"),
            @PrimaryKeyJoinColumn(name = "a_fk", referencedColumnName = "a")
        }, foreignKey = @ForeignKey(name = "fk_circle_shape"))
        class Circle extends Shape { double radius; }
        @Entity @PrimaryKeyJoinColumns(value = {}, foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
        class Square extends Shape { }