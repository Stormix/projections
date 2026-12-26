
        import jakarta.persistence.*;
        import java.util.Set;
        @Entity class Vendor { @Id Long id; }
        @Entity class Order {
            @Id Long id;
            @ManyToOne @JoinColumn(name = "vendor_id", foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT)) Vendor vendor;
            @ManyToOne @JoinColumn(name = "backup_id", foreignKey = @ForeignKey(name = "fk_backup")) Vendor backup;
            @ManyToMany @JoinTable(name = "order_vendors", foreignKey = @ForeignKey(value = ConstraintMode.NO_CONSTRAINT),
                inverseForeignKey = @ForeignKey(name = "fk_vendor")) Set<Vendor> vendors;
        }