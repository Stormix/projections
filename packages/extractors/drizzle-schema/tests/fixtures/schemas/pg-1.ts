import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  pgView,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const genre = pgEnum("genre", ["fiction", "history", "science"]);

export const authors = pgTable("authors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  born: integer("born"),
});

export const books = pgTable(
  "books",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: varchar("title", { length: 200 }).notNull(),
    genre: genre("genre").notNull().default("fiction"),
    price: numeric("price", { precision: 8, scale: 2 }),
    inPrint: boolean("in_print").notNull().default(true),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [index("books_title_idx").on(t.title), check("books_price_positive", sql`${t.price} >= 0`)],
);

export const bookAuthors = pgTable(
  "book_authors",
  {
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    authorId: integer("author_id")
      .notNull()
      .references(() => authors.id, { onDelete: "restrict", onUpdate: "cascade" }),
    position: integer("position").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.authorId] })],
);

export const members = pgTable(
  "members",
  {
    id: serial("id").primaryKey(),
    email: text("email").notNull(),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [unique("members_email_unique").on(t.email)],
);

export const lending = pgSchema("lending");

export const loanStatus = lending.enum("loan_status", ["open", "returned"]);

export const loans = lending.table(
  "loans",
  {
    id: serial("id").primaryKey(),
    bookId: uuid("book_id").notNull(),
    memberId: integer("member_id"),
    status: loanStatus("status").notNull().default("open"),
    dueOn: timestamp("due_on").notNull(),
  },
  (t) => [
    foreignKey({ name: "loans_book_fk", columns: [t.bookId], foreignColumns: [books.id] }).onDelete("cascade"),
    foreignKey({ name: "loans_member_fk", columns: [t.memberId], foreignColumns: [members.id] }).onDelete("set null"),
    uniqueIndex("loans_book_member_idx").on(t.bookId, t.memberId),
  ],
);

export const inPrintBooks = pgView("in_print_books").as((qb) =>
  qb.select({ id: books.id, title: books.title }).from(books).where(sql`${books.inPrint}`),
);
