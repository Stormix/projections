
        import jakarta.persistence.*;
        import java.util.List;
        @Embeddable class Line { int quantity; @ManyToOne @JoinColumn(name = "product_ref") Product product; }
        @Entity class Product { @Id Long id; }
        @Entity class Cart {
            @Id Long id;
            @ElementCollection
            @CollectionTable(name = "cart_lines", indexes = @Index(name = "ix_lines_product", columnList = "product_ref"))
            @AssociationOverride(name = "product", joinColumns = @JoinColumn(name = "item_ref"))
            List<Line> lines;
        }