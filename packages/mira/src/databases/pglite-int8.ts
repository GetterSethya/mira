/**
 * PGlite int8 parsing shared by the Node and browser presets.
 *
 * PostgreSQL int8 (OID 20) defaults to a JS number below 2^53 in PGlite, which
 * breaks Mira's decimal-string seqId and cursor contract. Parsing it as a bigint
 * matches `@effect/sql-pg`; `postgresDialect` normalizes it to the canonical
 * decimal string.
 */
export const PGLITE_INT8_OID = 20

export const pgliteParsers: Record<number, (value: string) => bigint> = {
  [PGLITE_INT8_OID]: (value) => BigInt(value)
}
