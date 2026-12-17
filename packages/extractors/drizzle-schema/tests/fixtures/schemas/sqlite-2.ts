import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, primaryKey, real, sqliteTable, sqliteView, text, unique } from "drizzle-orm/sqlite-core";

export const authors = sqliteTable("authors", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  born: integer("born"),
  bio: text("bio"),
});

export const books = sqliteTable(
  "books",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    genre: text("genre", { enum: ["fiction", "history", "science"] }).notNull().default("fiction"),
    price: real("price"),
    inPrint: integer("in_print", { mode: "boolean" }).notNull().default(true),
  },
  (t) => [index("books_title_idx").on(t.title), check("books_price_positive", sql`${t.price} >= 0`)],
);

export const bookAuthors = sqliteTable(
  "book_authors",
  {
    bookId: text("book_id").notNull().references(() => books.id, { onDelete: "cascade" }),
    authorId: integer("author_id").notNull(),
    position: integer("position").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.authorId] }),
    foreignKey({ name: "ba_author_fk", columns: [t.authorId], foreignColumns: [authors.id] }).onDelete("restrict").onUpdate("cascade"),
  ],
);

export const members = sqliteTable(
  "members",
  {
    id: integer("id").primaryKey(),
    email: text("email").notNull(),
    joinedAt: integer("joined_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [unique("members_email_unique").on(t.email)],
);

export const inPrintBooks = sqliteView("in_print_books").as((qb) =>
  qb.select({ id: books.id, title: books.title }).from(books).where(sql`${books.inPrint}`),
);
