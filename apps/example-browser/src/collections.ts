import { AuthCollection, BaseCollection, Field, ViewCollection } from "@gettersethya/mira-client"
import { defineRule } from "@gettersethya/mira/browser"

export const Users = AuthCollection.define("users", {
  name: Field.text({ required: false })
})

export const Posts = BaseCollection.define("posts", {
  title: Field.text({ required: true }),
  body: Field.text({ required: false }),
  author: Field.relation(Users, { required: true }),
  attachment: Field.file({
    required: false,
    protected: true,
    mimeTypes: ["image/png", "image/jpeg", "image/webp", "text/plain"]
  })
})

/** A public collection the preset acceptance suite uses for CRUD and booleans. */
export const PresetProbe = BaseCollection.define("preset_probe", {
  title: Field.text({ required: true }),
  done: Field.boolean({ required: false })
})

/**
 * Verification-only collections for the OPFS table rebuild check.
 *
 * All three versions share the `rebuild_items` name so the stored schema is
 * diffed into an `alterColumn` step. The view collections read the physical
 * facts the check needs without adding a diagnostics route to the library.
 */

export const RebuildItemsV1 = BaseCollection.define("rebuild_items", {
  title: Field.text({ required: true, indexed: true }),
  note: Field.text({ required: false })
})

/** `note` changes from text to integer, which forces a table rebuild. */
export const RebuildItemsV2 = BaseCollection.define("rebuild_items", {
  title: Field.text({ required: true, indexed: true }),
  note: Field.integer({ required: false })
})

/**
 * The rebuild still runs because `note` changes type, then the unique index on
 * `title` fails on duplicate rows and the migration transaction rolls back.
 */
export const RebuildItemsBroken = BaseCollection.define("rebuild_items", {
  title: Field.text({ required: true, unique: true }),
  note: Field.integer({ required: false })
})

export const PublishedItems = ViewCollection.define(
  "published_items",
  "SELECT id, seqId, title FROM rebuild_items",
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    title: Field.text().view()
  }
)

export const JournalProbe = ViewCollection.define(
  "journal_probe",
  "SELECT 'journal' AS id, 1 AS seqId, journal_mode FROM pragma_journal_mode",
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    journal_mode: Field.text().view()
  }
)

export const IndexProbe = ViewCollection.define(
  "index_probe",
  `SELECT
     name AS id,
     CAST(ROW_NUMBER() OVER (ORDER BY name) AS INTEGER) AS seqId,
     name,
     "unique" AS is_unique
   FROM pragma_index_list('rebuild_items')`,
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    name: Field.text().view(),
    is_unique: Field.integer().view()
  }
)

export const ColumnProbe = ViewCollection.define(
  "column_probe",
  `SELECT
     name AS id,
     CAST(cid + 1 AS INTEGER) AS seqId,
     name,
     type,
     "notnull" AS not_null,
     dflt_value
   FROM pragma_table_info('rebuild_items')`,
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    name: Field.text().view(),
    type: Field.text().view(),
    not_null: Field.integer().view(),
    dflt_value: Field.text({ required: false }).view()
  }
)

export const SequenceProbe = ViewCollection.define(
  "sequence_probe",
  "SELECT 'rebuild_items' AS id, 1 AS seqId, seq AS high_water FROM sqlite_sequence WHERE name = 'rebuild_items'",
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    high_water: Field.integer().view()
  }
)

export const ScratchProbe = ViewCollection.define(
  "scratch_probe",
  `SELECT 'scratch' AS id, 1 AS seqId, COUNT(*) AS leftovers
   FROM sqlite_master
   WHERE name GLOB '_mira_rebuild_*'`,
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    leftovers: Field.integer().view()
  }
)

export const StoredSchemaProbe = ViewCollection.define(
  "stored_schema_probe",
  `SELECT
     name AS id,
     1 AS seqId,
     json_extract(schema, '$.properties.note.type') AS note_type
   FROM _collections
   WHERE name = 'rebuild_items'`,
  {
    id: Field.text().view(),
    seqId: Field.integer().view(),
    note_type: Field.text().view()
  }
)

export const userRules = defineRule(Users, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public()
}))

export const postRules = defineRule(Posts, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.authId(Users).neq(R.literal("")),
  update: R.field("author").eq(R.authId(Users)),
  delete: R.field("author").eq(R.authId(Users))
}))

export const presetProbeRules = defineRule(PresetProbe, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  update: R.public(),
  delete: R.public()
}))

/** One binding covers every rebuild version because they share the name. */
export const rebuildItemRules = defineRule(RebuildItemsV1, (R) => ({
  list: R.public(),
  view: R.public(),
  create: R.public(),
  delete: R.public()
}))

export const publishedItemsRules = defineRule(PublishedItems, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const journalProbeRules = defineRule(JournalProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const indexProbeRules = defineRule(IndexProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const columnProbeRules = defineRule(ColumnProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const sequenceProbeRules = defineRule(SequenceProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const scratchProbeRules = defineRule(ScratchProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))

export const storedSchemaProbeRules = defineRule(StoredSchemaProbe, (R) => ({
  list: R.public(),
  view: R.public()
}))
