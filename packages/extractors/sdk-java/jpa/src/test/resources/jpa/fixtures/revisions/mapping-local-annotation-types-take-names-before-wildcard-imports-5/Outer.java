import jakarta.persistence.*;
class Outer { @interface Entity {} @Entity static class Inner { @Id Long id; } }