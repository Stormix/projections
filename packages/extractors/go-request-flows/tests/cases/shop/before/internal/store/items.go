// Package store keeps the shop's items and orders in PostgreSQL.
package store

import (
	"context"
	"database/sql"
)

// Item is something the shop sells.
type Item struct {
	ID    string
	Name  string
	Price int
}

// Items stores items.
type Items interface {
	List(ctx context.Context) ([]Item, error)
	Get(ctx context.Context, id string) (Item, error)
	Create(ctx context.Context, item Item) error
}

// NewItems stores items in db.
func NewItems(db *sql.DB) Items { return &sqlItems{db: db} }

type sqlItems struct{ db *sql.DB }

func (s *sqlItems) List(ctx context.Context) ([]Item, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id, name, price FROM items")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []Item
	for rows.Next() {
		var item Item
		if err := rows.Scan(&item.ID, &item.Name, &item.Price); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *sqlItems) Get(ctx context.Context, id string) (Item, error) {
	var item Item
	err := s.db.QueryRowContext(ctx, "SELECT id, name, price FROM items WHERE id = $1", id).Scan(&item.ID, &item.Name, &item.Price)
	return item, err
}

func (s *sqlItems) Create(ctx context.Context, item Item) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO items (id, name, price) VALUES ($1, $2, $3)", item.ID, item.Name, item.Price)
	return err
}
