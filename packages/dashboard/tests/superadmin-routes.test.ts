import { describe, it } from "@effect/vitest"
import {
  AuthCollection,
  BaseCollection,
  Field,
  applyRulesToCollections,
  defineRule
} from "@gettersethya/mira"
import {
  LocalFileStorage,
  Mira,
  NodePlatform,
  SqliteDatabase
} from "@gettersethya/mira"
import { CollectionService, NotFoundError } from "@gettersethya/mira"
import { Effect, Result, Schema } from "effect"
import { HttpServerRequest } from "effect/http"
import { afterEach, expect, vi } from "vitest"

import { registerRoute } from "@/api/register.js"
import {
  MiraDashboard,
  SuperAdminCollection,
  generateRegisterToken,
  getRegisterToken,
  setRegisterToken
} from "@/index.js"

const Secrets = BaseCollection.define("secrets", {
  value: Field.text()
})

const UsersDef = AuthCollection.define("users", {})
const userRules = defineRule(UsersDef, (R) => ({
  list: R.field("id").eq(R.selfId()),
  view: R.field("id").eq(R.selfId()),
  create: R.public(),
  update: R.field("id").eq(R.selfId()),
  delete: R.field("id").eq(R.selfId())
}))
const Users = applyRulesToCollections([UsersDef], [userRules])[0]
if (Users === undefined) throw new Error("expected users collection")

const makeApp = () =>
  Mira.builder()
    .platform(NodePlatform)
    .database(SqliteDatabase({ filename: ":memory:" }))
    .storage(LocalFileStorage({ directory: "./tmp/test-dashboard-superadmin-routes" }))
    .collections([Secrets, Users])
    .build()
    .extend(MiraDashboard)

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
const decodeJsonObject = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))
const LoginResponse = Schema.Struct({ token: Schema.String })
const decodeLogin = Schema.decodeUnknownEffect(Schema.fromJsonString(LoginResponse))
const BootstrapStatus = Schema.Struct({ bootstrapped: Schema.Boolean })
const decodeBootstrapStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(BootstrapStatus))
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const postJson = (
  handler: (request: Request) => Promise<Response>,
  path: string,
  body: unknown,
  token?: string
) =>
  Effect.promise(() =>
    handler(
      new Request(`https://app.local${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` })
        },
        body: encodeJson(body)
      })
    )
  )

const getJson = (handler: (request: Request) => Promise<Response>, path: string, token?: string) =>
  Effect.promise(() =>
    handler(
      new Request(`https://app.local${path}`, {
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` }
      })
    )
  )

const responseText = (response: Response) => Effect.promise(() => response.text())
const responseJson = (response: Response) =>
  Effect.gen(function* () {
    const text = yield* responseText(response)
    return yield* decodeJsonObject(text)
  })

const registerBody = (token: string) => ({
  email: "owner@example.com",
  password: "owner-password",
  name: "Owner",
  token
})

const createBody = {
  email: "attacker@example.com",
  password: "attacker-password",
  passwordConfirm: "attacker-password",
  name: "Attacker"
}

const userBody = {
  email: "reader@example.com",
  password: "reader-password",
  passwordConfirm: "reader-password",
  name: "Reader"
}

afterEach(() => {
  setRegisterToken("")
})

describe("MiraDashboard superadmin route security", () => {
  it.effect("fails closed without creating when the bootstrap lookup fails", () => {
    setRegisterToken("lookup-test-token")
    const lookupError = new NotFoundError({ collection: "_superadmin", id: "lookup" })
    const failingService = CollectionService.of({
      list: () => Effect.fail(lookupError),
      view: () => Effect.die("unexpected view"),
      create: () => Effect.die("create must not run after a failed bootstrap lookup"),
      createMany: () => Effect.die("unexpected createMany"),
      update: () => Effect.die("unexpected update"),
      updateMany: () => Effect.die("unexpected updateMany"),
      delete: () => Effect.die("unexpected delete"),
      deleteMany: () => Effect.die("unexpected deleteMany")
    })
    const req = HttpServerRequest.fromWeb(
      new Request("https://app.local/_dashboard/api/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeJson(registerBody("lookup-test-token"))
      })
    )

    return registerRoute.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, req),
      Effect.provideService(CollectionService, failingService),
      Effect.result,
      Effect.map((result) => {
        expect(Result.isFailure(result)).toBe(true)
        if (Result.isFailure(result)) expect(result.failure).toBe(lookupError)
        return result
      }),
      Effect.ensuring(Effect.sync(() => setRegisterToken("")))
    )
  })

  it("keeps the dashboard rule map free of a public create rule and token API stable", () => {
    expect(SuperAdminCollection.schema["x-rules"]?.create).toBeUndefined()
    expect(SuperAdminCollection.schema["x-rules"]?.list).toBeDefined()
    expect(SuperAdminCollection.schema["x-rules"]?.update).toBeDefined()
    expect(getRegisterToken()).toBe("")
    expect(generateRegisterToken()).toMatch(/^[0-9a-f]{64}$/)
  })

  it.live("denies anonymous and non-admin generic create while preserving registration, login, and admin bypass", () => {
    const { handler, dispose } = makeApp().buildWebHandler()
    return Effect.gen(function* () {
      setRegisterToken("")

      const anonymousBefore = yield* postJson(handler, "/api/collections/_superadmin", createBody)
      expect(anonymousBefore.status).toBe(403)
      expect(yield* responseText(anonymousBefore)).toBe('{"error":"forbidden"}')

      const anonymousBulkBefore = yield* postJson(handler, "/api/collections/_superadmin/bulk", {
        records: [createBody]
      })
      expect(anonymousBulkBefore.status).toBe(403)
      expect(yield* responseText(anonymousBulkBefore)).toBe('{"error":"forbidden"}')

      const statusBefore = yield* getJson(handler, "/_dashboard/api/bootstrap-status")
      expect(statusBefore.status).toBe(200)
      const statusBeforeText = yield* responseText(statusBefore)
      const statusBeforeBody = yield* decodeBootstrapStatus(statusBeforeText)
      expect(statusBeforeBody.bootstrapped).toBe(false)

      const createdUser = yield* postJson(handler, "/api/collections/users", userBody)
      expect(createdUser.status).toBe(201)

      const userLogin = yield* postJson(handler, "/api/collections/users/auth-with-password", {
        email: "reader@example.com",
        password: "reader-password"
      })
      expect(userLogin.status).toBe(200)
      const userLoginBody = yield* decodeLogin(yield* responseText(userLogin))
      const nonAdminToken = userLoginBody.token

      const nonAdminBefore = yield* postJson(
        handler,
        "/api/collections/_superadmin",
        createBody,
        nonAdminToken
      )
      expect(nonAdminBefore.status).toBe(403)
      expect(yield* responseText(nonAdminBefore)).toBe('{"error":"forbidden"}')

      const nonAdminBulkBefore = yield* postJson(
        handler,
        "/api/collections/_superadmin/bulk",
        { records: [createBody] },
        nonAdminToken
      )
      expect(nonAdminBulkBefore.status).toBe(403)
      expect(yield* responseText(nonAdminBulkBefore)).toBe('{"error":"forbidden"}')

      const unarmedEmpty = yield* postJson(handler, "/_dashboard/api/register", registerBody(""))
      expect(unarmedEmpty.status).toBe(403)
      expect(yield* responseText(unarmedEmpty)).toBe('{"error":"invalid_token"}')

      const unarmedNonEmpty = yield* postJson(
        handler,
        "/_dashboard/api/register",
        registerBody("not-armed")
      )
      expect(unarmedNonEmpty.status).toBe(403)
      expect(yield* responseText(unarmedNonEmpty)).toBe('{"error":"invalid_token"}')

      const armedToken = generateRegisterToken()
      expect(armedToken).toMatch(/^[0-9a-f]{64}$/)
      setRegisterToken(armedToken)

      const wrongToken = yield* postJson(
        handler,
        "/_dashboard/api/register",
        registerBody("wrong-token")
      )
      expect(wrongToken.status).toBe(403)
      expect(yield* responseText(wrongToken)).toBe('{"error":"invalid_token"}')

      const emptyToken = yield* postJson(handler, "/_dashboard/api/register", registerBody(""))
      expect(emptyToken.status).toBe(403)
      expect(yield* responseText(emptyToken)).toBe('{"error":"invalid_token"}')

      const missingToken = yield* postJson(
        handler,
        "/_dashboard/api/register",
        { email: "owner@example.com", password: "owner-password", name: "Owner" }
      )
      expect(missingToken.status).toBe(400)
      expect(yield* responseText(missingToken)).toBe('{"error":"bad_request"}')

      const nullToken = yield* postJson(handler, "/_dashboard/api/register", {
        email: "owner@example.com",
        password: "owner-password",
        name: "Owner",
        token: null
      })
      expect(nullToken.status).toBe(400)
      expect(yield* responseText(nullToken)).toBe('{"error":"bad_request"}')

      const numericToken = yield* postJson(handler, "/_dashboard/api/register", {
        email: "owner@example.com",
        password: "owner-password",
        name: "Owner",
        token: 42
      })
      expect(numericToken.status).toBe(400)
      expect(yield* responseText(numericToken)).toBe('{"error":"bad_request"}')

      const registered = yield* postJson(
        handler,
        "/_dashboard/api/register",
        registerBody(armedToken)
      )
      expect(registered.status).toBe(201)
      const registeredBody = yield* responseJson(registered)
      expect(registeredBody["email"]).toBe("owner@example.com")

      const secondRegister = yield* postJson(
        handler,
        "/_dashboard/api/register",
        {
          email: "second@example.com",
          password: "second-password",
          name: "Second",
          token: armedToken
        }
      )
      expect(secondRegister.status).toBe(403)
      expect(yield* responseText(secondRegister)).toBe('{"error":"already_bootstrapped"}')

      const statusAfter = yield* getJson(handler, "/_dashboard/api/bootstrap-status")
      expect(statusAfter.status).toBe(200)
      const statusAfterText = yield* responseText(statusAfter)
      const statusAfterBody = yield* decodeBootstrapStatus(statusAfterText)
      expect(statusAfterBody.bootstrapped).toBe(true)

      const anonymousAfter = yield* postJson(handler, "/api/collections/_superadmin", createBody)
      expect(anonymousAfter.status).toBe(403)
      expect(yield* responseText(anonymousAfter)).toBe('{"error":"forbidden"}')

      const anonymousBulkAfter = yield* postJson(
        handler,
        "/api/collections/_superadmin/bulk",
        { records: [createBody] }
      )
      expect(anonymousBulkAfter.status).toBe(403)
      expect(yield* responseText(anonymousBulkAfter)).toBe('{"error":"forbidden"}')

      const nonAdminAfter = yield* postJson(
        handler,
        "/api/collections/_superadmin",
        createBody,
        nonAdminToken
      )
      expect(nonAdminAfter.status).toBe(403)
      expect(yield* responseText(nonAdminAfter)).toBe('{"error":"forbidden"}')

      const nonAdminBulkAfter = yield* postJson(
        handler,
        "/api/collections/_superadmin/bulk",
        { records: [createBody] },
        nonAdminToken
      )
      expect(nonAdminBulkAfter.status).toBe(403)
      expect(yield* responseText(nonAdminBulkAfter)).toBe('{"error":"forbidden"}')

      const login = yield* postJson(handler, "/api/collections/_superadmin/auth-with-password", {
        email: "owner@example.com",
        password: "owner-password"
      })
      expect(login.status).toBe(200)
      const loginBody = yield* decodeLogin(yield* responseText(login))
      const token = loginBody.token

      const anonymousSecrets = yield* getJson(handler, "/api/collections/secrets")
      expect(anonymousSecrets.status).toBe(403)

      const adminSecrets = yield* getJson(handler, "/api/collections/secrets", token)
      expect(adminSecrets.status).toBe(200)

      const added = yield* postJson(
        handler,
        "/_dashboard/api/superadmin/create",
        { email: "second@example.com", password: "second-password" },
        token
      )
      expect(added.status).toBe(201)
      expect((yield* responseJson(added))["email"]).toBe("second@example.com")
    }).pipe(Effect.ensuring(Effect.promise(() => dispose())))
  })

  it.live("does not log a public admin create warning for the fixed dashboard", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {})
    const { handler, dispose } = makeApp().buildWebHandler()

    return Effect.gen(function* () {
      const ready = yield* Effect.promise(() =>
        handler(new Request("https://app.local/__mira/ready"))
      )
      expect(ready.status).toBe(200)

      const messages = spy.mock.calls.flatMap((call) =>
        call.filter((arg): arg is string => typeof arg === "string")
      )
      expect(messages.some((message) => message.includes('Admin collection "_superadmin"'))).toBe(
        false
      )
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => dispose()).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
      )
    )
  })
})
