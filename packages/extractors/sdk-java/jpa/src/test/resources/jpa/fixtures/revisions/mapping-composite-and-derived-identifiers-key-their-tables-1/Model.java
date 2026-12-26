
        import jakarta.persistence.*;
        @Embeddable class LineId { Long orderId; @Column(name = "line_no") int number; }
        @Entity class Purchase { @Id Long id; }
        @Entity class Line {
            @EmbeddedId @AttributeOverride(name = "orderId", column = @Column(name = "purchase_id")) LineId key;
            String sku;
        }
        @Entity @IdClass(SlotKey.class) class Slot { @Id String room; @Id int hour; }
        @Entity class Receipt { @Id @OneToOne @JoinColumn(name = "purchase_id") Purchase purchase; String total; }
        @Entity class Note { @Id Long id; @ManyToOne Line<?> line; @ManyToOne @JoinColumn(name = "receipt", referencedColumnName = "purchase_id") Receipt receipt; }