import jakarta.persistence.*;
import java.util.*;
@Entity @Table(name = "\"OrderHeader\"") class Order {
    @Id Long id;
    @ManyToMany Set<Product> products;
    @OneToMany List<Coupon> appliedCoupons;
    @ManyToMany @JoinTable(name = "\"OrderTags\"") Set<Tag> tags;
}
@Entity @Table(name = "`ProductItem`") class Product { @Id Long id; @ManyToMany(mappedBy = "products") Set<Order> orders; }
@Entity class Coupon { @Id String code; }
@Entity @Table(name = "tag_values") class Tag { @Id Long id; }
