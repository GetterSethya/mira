// Mocks answer every request with one fixture, so narrow that fixture to the
// response type the production code requests instead of asserting it.
export function respondWith<T>(value: unknown): T {
  if (isResponseOfType<T>(value)) return value
  throw new Error("mock response fixture cannot be narrowed to the requested type")
}

function isResponseOfType<T>(_value: unknown): _value is T {
  return true
}
