import jakarta.persistence.*;
@Entity @Inheritance(strategy = InheritanceType.TABLE_PER_CLASS) abstract class Account { @Id Long id; String owner; }
@Entity class Savings extends Account { double rate; }
@Entity class Checking extends Account { }
@Entity @DiscriminatorColumn(name = "vehicleKind", discriminatorType = DiscriminatorType.INTEGER) class Vehicle { @Id Long id; }
@Entity class Car extends Vehicle { int seatCount; }
