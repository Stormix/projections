package store

import (
	"context"
	"database/sql"
)

// Order is an item ordered.
type Order struct {
	ID     string
	ItemID string
	Total  int
}

// Orders stores orders.
type Orders struct{ db *sql.DB }

// NewOrders stores orders in db.
func NewOrders(db *sql.DB) *Orders { return &Orders{db: db} }

// Place records an order.
func (o *Orders) Place(ctx context.Context, order Order) error {
	_, err := o.db.ExecContext(ctx, "INSERT INTO orders (id, item_id, total) VALUES ($1, $2, $3)", order.ID, order.ItemID, order.Total)
	return err
}
