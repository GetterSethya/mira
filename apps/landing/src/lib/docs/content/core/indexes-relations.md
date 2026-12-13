Indexes and relations are declared on a field or on the collection. This page covers both and how they serialize.

## Indexes

There are two ways to declare an index. Field-level flags are shorthand for a single-column index:

```ts
slug: Field.text({ unique: true }),
author: Field.relation(Users, { indexed: true }),
```

Collection-level indexes use the typed `I` callback, for example `.indexes((I) => [I.on("status"), I.unique("author", "slug")])`. The callback accepts only field names that exist on the collection. `Index.on(...fields)` makes a non-unique index and `Index.unique(...fields)` makes a unique one, and composite column order matters.

The flags and the callback both end up in the same serialized index list, so `unique` and `indexed` never appear on a property. They are TypeScript-only options that normalize into `x-indexes` during serialization.

To confirm an index, check the collection's index list, not the property.

## Relations

`Field.relation(Target, { field })` stores another collection's field value, defaulting to the target's `id`. At call time it resolves the target collection by name, and only the target collection name and target field survive into the serialized form. The collection object is a type-only reference used to type `expand` results. Relation values are validated as strings on write.

```ts
author: Field.relation(Users), // stores users.id
ownerEmail: Field.relation(Users, { field: "email" }),
```

Expansion joins the target's `id` column, and the target collection's `view` rule applies, so expanding a record you cannot read yields nothing. A relation declared with a different target field stores and validates that value but is not expanded by the current join, so use the related record's `id` when you need `expand`.
