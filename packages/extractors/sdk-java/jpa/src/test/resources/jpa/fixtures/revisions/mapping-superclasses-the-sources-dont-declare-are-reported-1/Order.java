import jakarta.persistence.*;
@Entity class Order extends AbstractAudited implements java.io.Serializable { @Id Long id; }