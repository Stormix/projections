import jakarta.persistence.*;
@Entity @Table(name = "\"OrderHeader\"", schema = "`Sales`") class Order {
    @Id @Column(name = "`OrderId`") Long id;
    @Column(name = "\"placedAt\"") java.time.Instant placedAt;
    String customerName;
}
