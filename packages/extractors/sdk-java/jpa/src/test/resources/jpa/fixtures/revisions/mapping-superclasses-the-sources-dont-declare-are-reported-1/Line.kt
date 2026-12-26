import jakarta.persistence.*
@Entity class Line : Base(), Comparable<Line> { @Id var id: Long = 0 }