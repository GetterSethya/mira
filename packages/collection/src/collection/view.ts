import { ViewCollectionConfigError } from "./errors.js"
import { toJSONSchema } from "./serialize.js"
import type { StartupCheck } from "./startup-check.js"
import type { AnyCollectionDef, CollectionSchema, FieldDef, FieldsMap } from "./types.js"

type ViewFieldName = "id" | "seqId"

type ViewFields = {
  id:    FieldDef & { viewOnly: true }
  seqId: FieldDef & { viewOnly: true }
}

/**
 * Builder returned by `ViewCollection.define()`.
 * Immediately satisfies `AnyCollectionDef` — no terminal `.build()` needed.
 * Views have no `.indexes()` — they are not physical tables.
 * Each chained method returns a new builder; the original is unchanged.
 */
export type ViewCollectionBuilder<F extends FieldsMap> = {
  name: string
  fields: F
  schema: CollectionSchema & { "x-collection-kind": "view" }
}

const viewFieldMessage = (name: string, field: ViewFieldName) =>
  `ViewCollection "${name}": "${field}" must be declared with .view()`

const invalidViewField = (
  fields: Record<string, { viewOnly?: boolean }>
): ViewFieldName | undefined => {
  if (!fields.id || fields.id.viewOnly !== true) return "id"
  if (!fields.seqId || fields.seqId.viewOnly !== true) return "seqId"
  return undefined
}

/**
 * Pure runtime check for an already serialized collection. Returns an error
 * only when the collection is a view whose schema does not mark `id` or
 * `seqId` with `x-view-only: true`; `id` is checked before `seqId`.
 */
export function viewCollectionConfigError(
  collection: AnyCollectionDef
): StartupCheck<undefined, ViewCollectionConfigError> {
  if (collection.schema["x-collection-kind"] !== "view") {
    return { ok: true, value: undefined }
  }
  const properties = collection.schema.properties
  let field: ViewFieldName | undefined
  if (properties.id?.["x-view-only"] !== true) {
    field = "id"
  } else if (properties.seqId?.["x-view-only"] !== true) {
    field = "seqId"
  }
  if (field === undefined) return { ok: true, value: undefined }
  return {
    ok: false,
    error: new ViewCollectionConfigError({
      message: viewFieldMessage(collection.name, field),
      collection: collection.name,
      field
    })
  }
}

/** @internal Exported for testing only. */
export function validateViewFields(name: string, fields: Record<string, { viewOnly?: boolean }>): void {
  const field = invalidViewField(fields)
  if (field === undefined) return
  throw new ViewCollectionConfigError({
    message: viewFieldMessage(name, field),
    collection: name,
    field
  })
}

function makeViewBuilder<F extends ViewFields & FieldsMap>(
  name: string,
  query: string,
  fields: F
): ViewCollectionBuilder<F> {
  let _schema: (CollectionSchema & { "x-collection-kind": "view" }) | undefined
  return {
    name,
    fields,
    get schema(): CollectionSchema & { "x-collection-kind": "view" } {
      if (_schema === undefined) {
        _schema = toJSONSchema("view", name, fields, {
          viewQuery: query,
        })
      }
      return _schema
    },
  }
}

/**
 * Defines a read-only view collection backed by a raw SQL query.
 * Requires `id` and `seqId` in the field map, both declared with `.view()`.
 * No indexes are supported.
 *
 * @example
 * const ActivePosts = ViewCollection.define(
 *   "active_posts",
 *   `WITH ranked AS (
 *      SELECT p.id, p.title, ROW_NUMBER() OVER (ORDER BY p.created DESC) AS seqId
 *      FROM posts p WHERE p.status = 'active'
 *    ) SELECT * FROM ranked`,
 *   {
 *     id:    Field.text().view(),
 *     seqId: Field.integer().view(),
 *     title: Field.text().view()
 *   }
 * )
 */
export const ViewCollection = {
  define<F extends ViewFields & FieldsMap>(
    name: string,
    query: string,
    fields: F
  ): ViewCollectionBuilder<F> {
    validateViewFields(name, fields)
    return makeViewBuilder(name, query, fields)
  }
}
