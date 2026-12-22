import { MiraDashboard } from "@gettersethya/mira-dashboard"
import { LocalFileStorage, Mira, NodePlatform, SqliteDatabase } from "@gettersethya/mira"
import { Cause, Data, Effect, Schema } from "effect"

class ScriptError extends Data.TaggedError("ScriptError")<{ readonly message: string }> {}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const createBody = encodeJson({
  email: "attacker@example.com",
  password: "attacker-password",
  passwordConfirm: "attacker-password",
  name: "Attacker"
})

const program = Effect.gen(function* () {
  const app = Mira.builder()
    .platform(NodePlatform)
    .database(SqliteDatabase({ filename: ":memory:" }))
    .storage(LocalFileStorage({ directory: "./dashboard-smoke-uploads" }))
    .collections([])
    .build()
    .extend(MiraDashboard)
  const { handler, dispose } = app.buildWebHandler()

  yield* Effect.gen(function* () {
    const status = yield* Effect.promise(() =>
      handler(new Request("https://app.local/_dashboard/api/bootstrap-status"))
    )
    if (status.status !== 200) {
      return yield* new ScriptError({
        message: `packed dashboard bootstrap-status returned ${status.status}`
      })
    }

    const create = yield* Effect.promise(() =>
      handler(
        new Request("https://app.local/api/collections/_superadmin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: createBody
        })
      )
    )
    if (create.status !== 403) {
      return yield* new ScriptError({
        message: `packed dashboard anonymous superadmin create returned ${create.status}`
      })
    }

    console.log("pack dashboard smoke ok - Node MiraDashboard loaded and denied anonymous create")
  }).pipe(Effect.ensuring(Effect.promise(() => dispose())))
})

void program.pipe(
  Effect.catchCause((cause) =>
    Effect.sync(() => {
      console.error(Cause.pretty(cause))
      process.exitCode = 1
    })
  ),
  Effect.runPromise
)
