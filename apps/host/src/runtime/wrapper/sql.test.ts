import { expect, test } from "bun:test";
import { refusal, statements } from "./sql";

const rebuild = `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_items\` (\`id\` integer PRIMARY KEY, \`text\` text);
--> statement-breakpoint
INSERT INTO \`__new_items\`("id", "text") SELECT "id", "text" FROM \`items\`;--> statement-breakpoint
DROP TABLE \`items\`;--> statement-breakpoint
ALTER TABLE \`__new_items\` RENAME TO \`items\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;`;

test("drizzle-kit's rebuild, its pragmas and breakpoints included, may run", () => {
  expect(statements(rebuild)).toHaveLength(6);
  expect(refusal(rebuild)).toBeUndefined();
});

test("a trigger's body, with CASE … END inside, is one statement", () => {
  const trigger = `CREATE TRIGGER stamp AFTER INSERT ON items BEGIN
  UPDATE items SET text = CASE WHEN new.text = '' THEN 'untitled' ELSE new.text END WHERE id = new.id;
  SELECT 1;
END;
CREATE INDEX items_text ON items (text);`;
  expect(statements(trigger).map((statement) => statement.words[0])).toEqual(["create", "create"]);
  expect(refusal(trigger)).toBeUndefined();
});

test("a column named end stays inside the trigger until its closing END", () => {
  const trigger = `CREATE TRIGGER stamp AFTER INSERT ON slots BEGIN
  UPDATE slots SET note = NEW.end WHERE rowid = NEW.rowid;
  /* end of body */ END;`;
  expect(statements(trigger)).toHaveLength(1);
  expect(refusal(trigger)).toBeUndefined();
  expect(refusal(trigger + " END TRANSACTION;")).toContain("may not END a transaction");
});

test("words inside strings, quoted names and comments are not statements", () => {
  const quiet = `-- COMMIT; here is only a comment
/* BEGIN; neither */
INSERT INTO notes (text) VALUES ('BEGIN; COMMIT; it''s text');
CREATE TABLE "end" ([begin] text);`;
  expect(refusal(quiet)).toBeUndefined();
  expect(statements(quiet)).toHaveLength(2);
});

test("a statement that owns a transaction, or sets defer_foreign_keys, is refused", () => {
  for (const sql of [
    "BEGIN; CREATE TABLE t (id integer);",
    "CREATE TABLE t (id integer); COMMIT;",
    "END TRANSACTION",
    "ROLLBACK",
    "SAVEPOINT s1; RELEASE s1;",
    "PRAGMA defer_foreign_keys = ON; CREATE TABLE t (id integer);",
    "PRAGMA main.defer_foreign_keys = OFF",
  ])
    expect(refusal(sql)).toBeString();
});

test("a statement over 100 KB is refused, the file as a whole is not", () => {
  const value = "x".repeat(60_000);
  const two = `INSERT INTO t VALUES ('${value}'); INSERT INTO t VALUES ('${value}');`;
  expect(refusal(two)).toBeUndefined();
  expect(refusal(`INSERT INTO t VALUES ('${value}${value}');`)).toContain("at most 100 KB");
});

test("a quoted pragma name is still the pragma it names", () => {
  for (const sql of [
    'PRAGMA "defer_foreign_keys" = ON',
    "PRAGMA main.`defer_foreign_keys` = ON",
    "PRAGMA [defer_foreign_keys] = 1",
    "PRAGMA 'defer_foreign_keys' = 1",
  ])
    expect(refusal(sql)).toBeString();
  expect(refusal('PRAGMA "foreign_keys" = OFF')).toBeUndefined();
});

test("a pragma is named by its name, not its argument", () => {
  expect(refusal('PRAGMA table_info("defer_foreign_keys")')).toBeUndefined();
  expect(refusal("PRAGMA main.table_info(defer_foreign_keys)")).toBeUndefined();
  expect(refusal('PRAGMA "defer_foreign_keys"')).toBeString();
  expect(refusal("PRAGMA main . defer_foreign_keys = 1")).toBeString();
});
