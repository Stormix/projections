
        package app.model
        import app.db.Names
        import jakarta.persistence.*
        import org.hibernate.annotations.ColumnDefault
        import org.hibernate.annotations.OnDelete
        import org.hibernate.annotations.OnDeleteAction
        @Entity
        @Table(name = Names.TABLE, indexes = [Index(name = "ix_recent", columnList = "posted_on DESC, amount", unique = true)])
        class Entry(
            @Id val id: Long = 0,
            @Column(name = "posted_on") @ColumnDefault("now()") val postedOn: java.time.LocalDate? = null,
            val amount: Long = 0,
            @ManyToOne @OnDelete(action = OnDeleteAction.CASCADE)
            @JoinColumn(foreignKey = ForeignKey(name = "fk_entry_book")) val book: Book? = null,
        )
        @Entity class Book(@Id val id: Long = 0)