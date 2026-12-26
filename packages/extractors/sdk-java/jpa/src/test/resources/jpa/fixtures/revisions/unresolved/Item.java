import jakarta.persistence.*;
@Entity @Table(name = Missing.NAME) class Item { @Id Long id; @ManyToOne Vendor vendor; }
