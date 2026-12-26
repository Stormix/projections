
        import jakarta.persistence.*;
        import java.util.*;
        @Entity(name = "Author") @Table(schema = "library", catalog = "main") class Writer {
            @Id Long id;
            @ManyToMany Set<Book> books;
            @OneToMany List<Prize> prizes;
        }
        @Entity class Book { @Id @Column(name = "isbn") String code; @ManyToMany(mappedBy = "books") Set<Writer> authors; }
        @Entity class Prize { @Id Long id; }