package app.model
import app.db.Names
import jakarta.persistence.*
import org.hibernate.annotations.ColumnDefault
import org.hibernate.annotations.OnDelete
import org.hibernate.annotations.OnDeleteAction
@Entity
@Table(name = Names.TABLE, indexes = [Index(name = "ix_recent", columnList = "postedOn DESC, amount", unique = true)], uniqueConstraints = [UniqueConstraint(columnNames = ["bookId", "postedOn"])])
class Entry(
    @Id val id: Long = 0,
    @Column(name = "postedOn") @ColumnDefault("now()") val postedOn: java.time.LocalDate? = null,
    val amount: Long = 0,
    @ManyToOne @OnDelete(action = OnDeleteAction.CASCADE)
    @JoinColumn(name = "bookId", foreignKey = ForeignKey(name = "fk_entry_book")) val book: Book? = null,
)
@Entity class Book(@Id val id: Long = 0)
