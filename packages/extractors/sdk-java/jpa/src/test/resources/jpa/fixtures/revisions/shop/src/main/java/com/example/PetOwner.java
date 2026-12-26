package com.example;

import jakarta.persistence.*;

@Entity
public class PetOwner {
    @Id Long id;
    String firstName;
}
