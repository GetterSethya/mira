import { Effect, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { CollectionService } from "@gettersethya/mira"
import { getRegisterToken } from "@/superadmin.js"
import { SuperAdminCollection } from "@/superadmin.js"

const RegisterBodySchema = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  name: Schema.String,
  token: Schema.String
})

const adminCtx = { headers: {}, query: {}, admin: true as const }

export const registerRoute = Effect.gen(function* () {
  const req = yield* HttpServerRequest.HttpServerRequest
  const body = yield* req.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(RegisterBodySchema)))
  const expectedToken = getRegisterToken()

  if (
    expectedToken.length === 0 ||
    body.token.length === 0 ||
    body.token !== expectedToken
  ) {
    return HttpServerResponse.jsonUnsafe({ error: "invalid_token" }, { status: 403 })
  }

  const svc = yield* CollectionService
  const bootstrapped = yield* svc.list(SuperAdminCollection, null, 1, adminCtx)

  if (bootstrapped.items.length > 0) {
    return HttpServerResponse.jsonUnsafe({ error: "already_bootstrapped" }, { status: 403 })
  }

  const record = yield* svc.create(
    SuperAdminCollection,
    {
      email: body.email,
      password: body.password,
      name: body.name
    },
    adminCtx
  )

  return HttpServerResponse.jsonUnsafe({ id: record["id"], email: record["email"] }, { status: 201 })
})
