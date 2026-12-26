package shop;
import jakarta.persistence.*;
import external.Vendor;
@Entity class Order { @Id Long id; @ManyToOne Vendor vendor; }