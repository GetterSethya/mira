import { describe, it } from "@effect/vitest"
import type { AnyCollectionDef } from "@gettersethya/mira-client"
import { AuthCollection, BaseCollection } from "@gettersethya/mira-client"
import { Field } from "@gettersethya/mira-client"
import { Effect, Match, Result, Schema } from "effect"
import { expect } from "vitest"

import { buildInputSchemas, parseErrToValidationError } from "@/collection-service/input-schema.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createDecode(colDef: AnyCollectionDef, input: unknown) {
  return Schema.decodeUnknownEffect(buildInputSchemas(colDef).create)(input)
}

function updateDecode(colDef: AnyCollectionDef, input: unknown) {
  return Schema.decodeUnknownEffect(buildInputSchemas(colDef).update)(input)
}

// ---------------------------------------------------------------------------
// propertyToSchema — type mapping
// ---------------------------------------------------------------------------

describe("propertyToSchema — type mapping", () => {
  it.effect("Field.text() — valid string succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* createDecode(col, { title: "hello" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.text() — wrong type fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* createDecode(col, { title: 42 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.length).toBeGreaterThan(0)
      }
    })
  )

  it.effect("Field.text({ minLength: 3 }) — too short fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ minLength: 3 }) })
      const result = yield* createDecode(col, { title: "ab" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.text({ maxLength: 5 }) — too long fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ maxLength: 5 }) })
      const result = yield* createDecode(col, { title: "abcdef" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.text({ minLength: 2, maxLength: 5 }) — at min succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ minLength: 2, maxLength: 5 }) })
      const result = yield* createDecode(col, { title: "ab" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.email() — valid email succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { email: Field.email() })
      const result = yield* createDecode(col, { email: "a@b.com" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.email() — invalid email fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { email: Field.email() })
      const result = yield* createDecode(col, { email: "notanemail" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.number() — valid number succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { score: Field.number() })
      const result = yield* createDecode(col, { score: 3.14 }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.number({ min: 0 }) — below min fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { score: Field.number({ min: 0 }) })
      const result = yield* createDecode(col, { score: -1 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.number({ max: 100 }) — above max fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { score: Field.number({ max: 100 }) })
      const result = yield* createDecode(col, { score: 101 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.integer() — valid integer succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { count: Field.integer() })
      const result = yield* createDecode(col, { count: 5 }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.integer() — float rejected", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { count: Field.integer() })
      const result = yield* createDecode(col, { count: 1.5 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.integer({ min: 1 }) — at min succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { count: Field.integer({ min: 1 }) })
      const result = yield* createDecode(col, { count: 1 }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.boolean() — valid boolean succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { active: Field.boolean() })
      const result = yield* createDecode(col, { active: true }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.boolean() — wrong type fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { active: Field.boolean() })
      const result = yield* createDecode(col, { active: "yes" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.date() — string passes", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { at: Field.date() })
      const result = yield* createDecode(col, { at: "2024-01-01" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.json() — any value passes", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { meta: Field.json() })
      const result = yield* createDecode(col, { meta: { x: 1 } }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.file() — string passes", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { avatar: Field.file() })
      const result = yield* createDecode(col, { avatar: "key/abc" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.literalText() — valid literal value succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { role: Field.literalText({ literal: ["admin", "agent"] }) })
      const result = yield* createDecode(col, { role: "admin" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.literalText() — invalid literal value fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { role: Field.literalText({ literal: ["admin", "agent"] }) })
      const result = yield* createDecode(col, { role: "superadmin" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.literalText() optional — undefined succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { role: Field.literalText({ literal: ["admin", "agent"], required: false }) })
      const result = yield* createDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("Field.literalText() optional — invalid string fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { role: Field.literalText({ literal: ["admin", "agent"], required: false }) })
      const result = yield* createDecode(col, { role: "nope" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.literalText() — custom error on literal constraint", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        role: Field.literalText({ literal: ["a", "b"], error: (k) => k === "literal" ? "bad value" : undefined })
      })
      const result = yield* createDecode(col, { role: "c" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("bad value"))).toBe(true)
      }
    })
  )
})

// ---------------------------------------------------------------------------
// Struct assembly — required vs optional
// ---------------------------------------------------------------------------

describe("struct assembly", () => {
  it.effect("required field missing → create fails", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* createDecode(col, {}).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("required field missing → update succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* updateDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("optional field absent → create succeeds", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ required: false }) })
      const result = yield* createDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("unknown keys are stripped", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* createDecode(col, { title: "x", extra: 1 }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect("extra" in result.success).toBe(false)
      }
    })
  )

  it.effect("x-system fields excluded from schema (stripped as unknown keys)", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const result = yield* createDecode(col, { title: "x", id: "hack" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect("id" in result.success).toBe(false)
      }
    })
  )
})

// ---------------------------------------------------------------------------
// error callback
// ---------------------------------------------------------------------------

describe("error callback", () => {
  it.effect("minLength custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        title: Field.text({ minLength: 5, error: (k) => (k === "minLength" ? "Too short" : "Bad") })
      })
      const result = yield* createDecode(col, { title: "ab" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Too short"))).toBe(true)
      }
    })
  )

  it.effect("maxLength custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        title: Field.text({ maxLength: 3, error: (k) => (k === "maxLength" ? "Too long" : "Bad") })
      })
      const result = yield* createDecode(col, { title: "abcd" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Too long"))).toBe(true)
      }
    })
  )

  it.effect("minimum custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        n: Field.number({ min: 1, error: (k) => (k === "minimum" ? "Too small" : "Bad") })
      })
      const result = yield* createDecode(col, { n: 0 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Too small"))).toBe(true)
      }
    })
  )

  it.effect("maximum custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        n: Field.number({ max: 10, error: (k) => (k === "maximum" ? "Too big" : "Bad") })
      })
      const result = yield* createDecode(col, { n: 11 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Too big"))).toBe(true)
      }
    })
  )

  it.effect("int custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        n: Field.integer({ error: (k) => (k === "int" ? "Must be int" : "Bad") })
      })
      const result = yield* createDecode(col, { n: 1.5 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Must be int"))).toBe(true)
      }
    })
  )

  it.effect("email custom message fires", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        e: Field.email({ error: (k) => (k === "email" ? "Bad email" : "Bad") })
      })
      const result = yield* createDecode(col, { e: "x" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Bad email"))).toBe(true)
      }
    })
  )

  it.effect("Match.orElse fallback fires on type mismatch", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        title: Field.text({ error: (k) => Match.value(k).pipe(Match.orElse(() => "Fallback")) })
      })
      const result = yield* createDecode(col, { title: 42 }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Fallback"))).toBe(true)
      }
    })
  )

  it.effect("no error callback → default message (non-empty issues)", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ minLength: 3 }) })
      const result = yield* createDecode(col, { title: "a" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.length).toBeGreaterThan(0)
      }
    })
  )

  it.effect("required custom message fires on create", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        title: Field.text({ error: (k) => (k === "required" ? "Field needed" : "Bad") })
      })
      const result = yield* createDecode(col, {}).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("t")(result.failure)
        expect(ve.issues.some((i) => i.includes("Field needed"))).toBe(true)
      }
    })
  )

  it.effect("required message NOT fired on update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", {
        title: Field.text({ error: (k) => (k === "required" ? "Field needed" : "Bad") })
      })
      const result = yield* updateDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )
})

// ---------------------------------------------------------------------------
// Explicit null for optional fields (clearing a field) — issue #14
// ---------------------------------------------------------------------------

describe("null acceptance for optional fields", () => {
  it.effect("optional text — null accepted on create and update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ required: false }) })
      const onCreate = yield* createDecode(col, { title: null }).pipe(Effect.result)
      expect(Result.isSuccess(onCreate)).toBe(true)
      const onUpdate = yield* updateDecode(col, { title: null }).pipe(Effect.result)
      expect(Result.isSuccess(onUpdate)).toBe(true)
    })
  )

  it.effect("optional file — null accepted on create and update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { avatar: Field.file({ required: false }) })
      const onUpdate = yield* updateDecode(col, { avatar: null }).pipe(Effect.result)
      expect(Result.isSuccess(onUpdate)).toBe(true)
      const onCreate = yield* createDecode(col, { avatar: null }).pipe(Effect.result)
      expect(Result.isSuccess(onCreate)).toBe(true)
    })
  )

  it.effect("optional relation — null accepted on update", () =>
    Effect.gen(function* () {
      const users = BaseCollection.define("users", { name: Field.text() })
      const col = BaseCollection.define("t", { author: Field.relation(users, { required: false }) })
      const result = yield* updateDecode(col, { author: null }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("optional date — null accepted on update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { at: Field.date({ required: false }) })
      const result = yield* updateDecode(col, { at: null }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("optional boolean — null accepted on update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { active: Field.boolean({ required: false }) })
      const result = yield* updateDecode(col, { active: null }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("optional literalText — null accepted on update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { role: Field.literalText({ literal: ["admin", "agent"], required: false }) })
      const result = yield* updateDecode(col, { role: null }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("optional number — null accepted on update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { score: Field.number({ required: false }) })
      const result = yield* updateDecode(col, { score: null }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("required text — null rejected on create and update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text() })
      const onCreate = yield* createDecode(col, { title: null }).pipe(Effect.result)
      expect(Result.isFailure(onCreate)).toBe(true)
      const onUpdate = yield* updateDecode(col, { title: null }).pipe(Effect.result)
      expect(Result.isFailure(onUpdate)).toBe(true)
    })
  )

  it.effect("required file — null rejected on create and update", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { avatar: Field.file() })
      const onCreate = yield* createDecode(col, { avatar: null }).pipe(Effect.result)
      expect(Result.isFailure(onCreate)).toBe(true)
      const onUpdate = yield* updateDecode(col, { avatar: null }).pipe(Effect.result)
      expect(Result.isFailure(onUpdate)).toBe(true)
    })
  )

  it.effect("optional field missing — still accepted (missing key contract preserved)", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { title: Field.text({ required: false }) })
      const onCreate = yield* createDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(onCreate)).toBe(true)
      const onUpdate = yield* updateDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(onUpdate)).toBe(true)
    })
  )

  it.effect("non-required system field (auth emailVerified) — null rejected, not sent to a NOT NULL column", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const onCreate = yield* createDecode(col, {
        email: "a@b.com",
        password: "pw",
        emailVerified: null
      }).pipe(Effect.result)
      expect(Result.isFailure(onCreate)).toBe(true)
      const onUpdate = yield* updateDecode(col, { emailVerified: null }).pipe(Effect.result)
      expect(Result.isFailure(onUpdate)).toBe(true)
      const omitted = yield* updateDecode(col, {}).pipe(Effect.result)
      expect(Result.isSuccess(omitted)).toBe(true)
    })
  )
})

// ---------------------------------------------------------------------------
// AuthCollection input schema — regression for email/password being blocked
// ---------------------------------------------------------------------------

describe("AuthCollection input schema", () => {
  it.effect("email and password are required in create schema", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const missingPw = yield* createDecode(col, { email: "a@b.com" }).pipe(Effect.result)
      expect(Result.isFailure(missingPw)).toBe(true)
      if (Result.isFailure(missingPw)) {
        const ve = parseErrToValidationError("users")(missingPw.failure)
        expect(ve.issues).toEqual(["password: Missing key"])
      }
      const missingEmail = yield* createDecode(col, { password: "pw" }).pipe(Effect.result)
      expect(Result.isFailure(missingEmail)).toBe(true)
    })
  )

  it.effect("empty password fails create schema with the exact issue", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "a@b.com", password: "" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("users")(result.failure)
        expect(ve.issues).toEqual(["password: must not be empty"])
      }
    })
  )

  it.effect("empty password fails create schema for a passwordless collection", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {}, { email: { passwordless: true } })
      const result = yield* createDecode(col, { email: "a@b.com", password: "" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        const ve = parseErrToValidationError("users")(result.failure)
        expect(ve.issues).toEqual(["password: must not be empty"])
      }
    })
  )

  it.effect("empty password is accepted and preserved in the update schema", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* updateDecode(col, { password: "" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect(result.success["password"]).toBe("")
      }
    })
  )

  it.effect("whitespace-only password passes create schema without trimming", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "a@b.com", password: " " }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect(result.success["password"]).toBe(" ")
      }
    })
  )

  it.effect("valid email and password pass create schema", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "a@b.com", password: "secret" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("emailVerified is optional — create succeeds without it", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "a@b.com", password: "pw" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
    })
  )

  it.effect("invalid email format fails create schema", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "notanemail", password: "pw" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("generated fields (id, created, updated) are stripped by create schema", () =>
    Effect.gen(function* () {
      const col = AuthCollection.define("users", {})
      const result = yield* createDecode(col, { email: "a@b.com", password: "pw", id: "hack", created: "2024" }).pipe(Effect.result)
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        expect("id" in result.success).toBe(false)
        expect("created" in result.success).toBe(false)
      }
    })
  )
})

describe("text-kind validation bounds", () => {
  it.effect("Field.email() rejects a value over 320 characters", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { email: Field.email() })
      const result = yield* createDecode(col, { email: "a".repeat(321) + "@b.com" }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.date() rejects a value over 64 characters", () =>
    Effect.gen(function* () {
      const col = BaseCollection.define("t", { day: Field.date() })
      const result = yield* createDecode(col, { day: "2".repeat(65) }).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
    })
  )

  it.effect("Field.file() rejects a value over 255 characters and accepts a raised bound", () =>
    Effect.gen(function* () {
      const narrow = BaseCollection.define("t", { asset: Field.file() })
      const tooLong = yield* createDecode(narrow, { asset: "a".repeat(256) }).pipe(Effect.result)
      expect(Result.isFailure(tooLong)).toBe(true)

      const wide = BaseCollection.define("t", { asset: Field.file({ maxLength: 300 }) })
      const accepted = yield* createDecode(wide, { asset: "a".repeat(256) }).pipe(Effect.result)
      expect(Result.isSuccess(accepted)).toBe(true)
    })
  )

  it.effect("Field.relation() rejects a value wider than the target and accepts a raised bound", () =>
    Effect.gen(function* () {
      const users = BaseCollection.define("users", { code: Field.text({ maxLength: 500, unique: true }) })
      const narrow = BaseCollection.define("t", { userId: Field.relation(users, { field: "code" }) })
      const tooLong = yield* createDecode(narrow, { userId: "a".repeat(400) }).pipe(Effect.result)
      expect(Result.isFailure(tooLong)).toBe(true)

      const wide = BaseCollection.define("t", {
        userId: Field.relation(users, { field: "code", maxLength: 500 })
      })
      const accepted = yield* createDecode(wide, { userId: "a".repeat(400) }).pipe(Effect.result)
      expect(Result.isSuccess(accepted)).toBe(true)
    })
  )
})