
        import jakarta.persistence.*;
        import java.util.*;
        @Embeddable class Address { @Column(nullable = false) String street; int number; }
        @Embeddable class Note { String text; }
        @Entity class Customer {
            @Id Long id;
            @ElementCollection(targetClass = Address.class) List addresses;
            @ElementCollection Set<Address> homes;
            @ElementCollection Set<Note> notes;
        }