# Drizzle fixtures

We generated migrations from the same [synthetic schemas](schemas/) with
drizzle-kit 0.31.11 and 1.0.0-rc.6. The tests compare the models from
`library/<dialect>/0.x/` and `library/<dialect>/1.0/` after each migration.

Across all seven migrations, the 0.30.6 snapshots differed from 0.31.11 only
in `id` and `prevId`, so both versions share the `0.x/` fixtures.

## Regenerating

Use a separate empty directory outside the repository for each drizzle-kit
version. Copy the repository's `.npmrc` and the [`schemas/`](schemas/) directory
there. You don't need a database.

```sh
npm init -y
npm install --save-exact drizzle-kit@0.31.11 drizzle-orm@0.45.4
# In the other directories, use one of these instead.
# npm install --save-exact drizzle-kit@0.30.6 drizzle-orm@0.45.4
# npm install --save-exact drizzle-kit@1.0.0-rc.6 drizzle-orm@1.0.0-rc.6
```

Start with an empty `drizzle/` folder for each dialect. For MySQL and SQLite,
replace `postgresql` and the `pg` filename prefix below with `mysql` or `sqlite`
and run only steps 1 and 2.

```sh
cat > drizzle.config.ts <<'CONFIG'
import { defineConfig } from "drizzle-kit";
export default defineConfig({ dialect: "postgresql", schema: "./schema.ts", out: "./drizzle" });
CONFIG
for step in 1 2 3; do
  cp schemas/pg-$step.ts schema.ts
  npx drizzle-kit generate --name step_$step
done
```

The [rename test](../output.rs) checks that the primary key, index
and foreign key follow `books.id` to `titles.title_id`. Copy `rename/before.ts`
and `rename/after.ts` into a fresh directory with the RC packages installed.
The two hints answer drizzle-kit's rename prompts.

```sh
npx drizzle-kit generate --dialect postgresql --schema ./before.ts --name before
npx drizzle-kit generate --dialect postgresql --schema ./after.ts --name rename --hints '[
  {"type":"rename","kind":"table","from":["public","books"],"to":["public","titles"]},
  {"type":"rename","kind":"column","from":["public","titles","id"],"to":["public","titles","title_id"]}
]'
```

Each run creates new snapshot IDs and, for 1.0 RC, new folder timestamps.
After copying the migrations back into the fixtures, refresh the expected
output from the repository root.

```sh
PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-drizzle-schema
```
