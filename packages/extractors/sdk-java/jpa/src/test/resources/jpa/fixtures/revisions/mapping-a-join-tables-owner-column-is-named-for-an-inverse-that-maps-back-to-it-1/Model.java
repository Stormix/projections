
        import jakarta.persistence.*;
        import java.util.Set;
        @Entity class Writer { @Id Long id; @ManyToMany Set<Book> books; }
        @Entity class Reader { @Id Long id; @ManyToMany Set<Book> books; }
        @Entity class Book { @Id Long id; @ManyToMany(mappedBy = "books") Set<Writer> authors; }