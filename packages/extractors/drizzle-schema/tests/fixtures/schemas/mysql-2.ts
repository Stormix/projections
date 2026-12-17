import { sql } from "drizzle-orm";
import { check, foreignKey, index, int, mysqlEnum, mysqlTable, mysqlView, primaryKey, serial, text, timestamp, unique, varchar, boolean, decimal } from "drizzle-orm/mysql-core";

export const authors = mysqlTable("authors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  born: int("born"),
  bio: text("bio"),
});

export const books = mysqlTable(
  "books",
  {
    id: int("id").autoincrement().primaryKey(),
    title: varchar("title", { length: 200 }).notNull(),
    genre: mysqlEnum("genre", ["fiction", "history", "science"]).notNull().default("fiction"),
    price: decimal("price", { precision: 8, scale: 2 }),
    inPrint: boolean("in_print").notNull().default(true),
  },
  (t) => [index("books_title_idx").on(t.title), check("books_price_positive", sql`${t.price} >= 0`)],
);

export const bookAuthors = mysqlTable(
  "book_authors",
  {
    bookId: int("book_id").notNull().references(() => books.id, { onDelete: "cascade" }),
    authorId: int("author_id").notNull(),
    position: int("position").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.authorId] }),
    foreignKey({ name: "ba_author_fk", columns: [t.authorId], foreignColumns: [authors.id] }).onDelete("restrict").onUpdate("cascade"),
  ],
);

export const members = mysqlTable(
  "members",
  {
    id: serial("id").primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [unique("members_email_unique").on(t.email)],
);

export const inPrintBooks = mysqlView("in_print_books").as((qb) =>
  qb.select({ id: books.id, title: books.title }).from(books).where(sql`${books.inPrint}`),
);
