import { foreignKey, index, integer, pgTable, primaryKey } from "drizzle-orm/pg-core";

export const books = pgTable("titles", {
  id: integer("title_id").notNull(),
}, (t) => [
  primaryKey({ name: "books_pk", columns: [t.id] }),
  index("books_id_idx").on(t.id),
]);

export const loans = pgTable("loans", {
  bookId: integer("book_id"),
}, (t) => [
  foreignKey({ name: "loans_book_fk", columns: [t.bookId], foreignColumns: [books.id] }),
]);
