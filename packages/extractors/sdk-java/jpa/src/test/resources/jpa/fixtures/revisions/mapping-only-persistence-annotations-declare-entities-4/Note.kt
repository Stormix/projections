import jakarta.persistence.Entity as Persisted
import jakarta.persistence.Id
@Persisted class Note(@Id var id: Long? = null)