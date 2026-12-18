import { readDemoConfig } from "./browser-client.js"
import { Demo } from "./Demo.js"
import { useBoot } from "./use-boot.js"

const config = readDemoConfig(new URLSearchParams(location.search))

export default function App() {
  const boot = useBoot(config)

  if (boot.status === "ready") {
    return (
      <Demo config={config} client={boot.client} mira={boot.mira} warning={boot.warning} />
    )
  }

  return (
    <main className="app">
      <header>
        <h1>Mira in-tab browser example</h1>
        <p className="lead">
          A local-first backend inside one tab: the request worker serves the generated
          collection routes, and this page uses the typed Mira client.
        </p>
        <p className="status" role="status">
          {boot.status === "booting" ? "Booting the request worker." : boot.status}
        </p>
      </header>

      {boot.status === "booting" ? (
        <p className="telemetry">Waiting for the browser database and the request worker.</p>
      ) : (
        <section className="panel error">
          <h2>Storage</h2>
          <p>
            {boot.status === "failed"
              ? boot.message
              : boot.status === "evicted"
                ? `The database store was evicted. ${boot.message}`
                : boot.status === "version-mismatch"
                  ? `The stored database version does not match. ${boot.message}`
                  : `The storage check failed. ${boot.message}`}
          </p>
          {boot.status !== "failed" && boot.status !== "check-failed" ? (
            <button
              type="button"
              onClick={async () => {
                const reset = boot.reset
                if (reset === undefined) return
                await reset()
                location.reload()
              }}
            >
              Reset storage
            </button>
          ) : (
            <button type="button" onClick={() => location.reload()}>
              Reload
            </button>
          )}
        </section>
      )}
    </main>
  )
}
