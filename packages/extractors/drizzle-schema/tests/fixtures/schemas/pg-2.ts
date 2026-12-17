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
  pgMaterializedView,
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

export const genre = pgEnum("genre", ["fiction", "history", "science", "poetry"]);

export const authors = pgTable("authors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  born: integer("born"),
  bio: text("bio"),
});

export const books = pgTable(
  "books",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: varchar("title", { length: 255 }).notNull(),
    genre: genre("genre").notNull().default("fiction"),
    price: numeric("price", { precision: 8, scale: 2 }),
    inPrint: boolean("in_print").notNull().default(true),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    tags: text("tags").array(),
    slug: text("slug").generatedAlwaysAs(sql`lower("title")`),
  },
  (t) => [
    index("books_title_idx").on(t.title),
    index("books_genre_published_idx").on(t.genre, t.publishedAt.desc()),
    check("books_price_positive", sql`${t.price} >= 0`),
  ],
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
    phone: varchar("phone", { length: 32 }).unique(),
    joinedAt: timestamp("joined_at").notNull().defaultNow(),
  },
  (t) => [
    unique("members_email_unique").on(t.email),
    index("members_email_lower_idx").on(sql`lower(${t.email})`),
    index("members_phone_idx").on(t.phone).where(sql`${t.phone} is not null`),
  ],
);

export const reviews = pgTable(
  "reviews",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    memberId: integer("member_id")
      .notNull()
      .references(() => members.id),
    rating: integer("rating").notNull(),
    body: text("body"),
  },
  (t) => [
    unique("reviews_book_member_unique").on(t.bookId, t.memberId),
    check("reviews_rating_range", sql`${t.rating} between 1 and 5`),
  ],
);

export const lending = pgSchema("lending");

export const loanStatus = lending.enum("loan_status", ["open", "returned", "lost"]);

export const loans = lending.table(
  "loans",
  {
    id: serial("id").primaryKey(),
    bookId: uuid("book_id").notNull(),
    memberId: integer("member_id").notNull(),
    status: loanStatus("status").notNull().default("open"),
    dueOn: timestamp("due_on").notNull(),
  },
  (t) => [
    foreignKey({ name: "loans_book_fk", columns: [t.bookId], foreignColumns: [books.id] }).onDelete("cascade"),
    foreignKey({ name: "loans_member_fk", columns: [t.memberId], foreignColumns: [members.id] }).onDelete("cascade"),
    uniqueIndex("loans_book_member_idx").on(t.bookId, t.memberId),
  ],
);

export const renewals = lending.table("renewals", {
  id: serial("id").primaryKey(),
  loanId: integer("loan_id")
    .notNull()
    .references(() => loans.id, { onDelete: "cascade" }),
  renewedAt: timestamp("renewed_at").notNull().defaultNow(),
});

export const inPrintBooks = pgView("in_print_books").as((qb) =>
  qb.select({ id: books.id, title: books.title }).from(books).where(sql`${books.inPrint}`),
);

export const openLoans = lending.view("open_loans").as((qb) =>
  qb.select({ id: loans.id, dueOn: loans.dueOn }).from(loans).where(sql`${loans.status} = 'open'`),
);

export const genreCounts = pgMaterializedView("genre_counts").as((qb) =>
  qb.select({ genre: books.genre, total: sql<number>`count(*)`.as("total") }).from(books).groupBy(books.genre),
);
