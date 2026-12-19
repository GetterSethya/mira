import { describe, it } from "@effect/vitest"
import { expect } from "vitest"

import {
  assertValidAuthRateLimitPolicies,
  assertValidEmailRateLimitPolicies,
  authRateLimitPolicyError,
  defaultAuthRateLimitPolicies,
  defaultEmailRateLimitPolicies,
  emailRateLimitPolicyError
} from "@/rate-limit/index.js"
import { RateLimitPolicyConfigError } from "@/errors/startup.js"
import type { AuthRateLimitPolicies, EmailRateLimitPolicies } from "@/rate-limit/index.js"

describe("email rate-limit policy validation", () => {
  it("accepts the defaults", () => {
    expect(() => assertValidEmailRateLimitPolicies(defaultEmailRateLimitPolicies)).not.toThrow()
    expect(emailRateLimitPolicyError(defaultEmailRateLimitPolicies)).toEqual({
      ok: true,
      value: undefined
    })
  })

  it("rejects a request policy that fails closed", () => {
    const policies: EmailRateLimitPolicies = {
      ...defaultEmailRateLimitPolicies,
      requestRecipient: {
        ...defaultEmailRateLimitPolicies.requestRecipient,
        onStoreError: "deny"
      }
    }
    expect(() => assertValidEmailRateLimitPolicies(policies)).toThrow(
      RateLimitPolicyConfigError
    )
    expect(() => assertValidEmailRateLimitPolicies(policies)).toThrow(/request policy/)
    const check = emailRateLimitPolicyError(policies)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.error).toBeInstanceOf(RateLimitPolicyConfigError)
      expect(check.error._tag).toBe("RateLimitPolicyConfigError")
      expect(check.error.policy).toBe("email:request:recipient")
      expect(check.error.kind).toBe("email-request")
      expect(check.error.expected).toBe("allow")
      expect(check.error.actual).toBe("deny")
    }
  })

  it("rejects a send policy that fails open", () => {
    const policies: EmailRateLimitPolicies = {
      ...defaultEmailRateLimitPolicies,
      sendRecipient: {
        ...defaultEmailRateLimitPolicies.sendRecipient,
        onStoreError: "allow"
      }
    }
    expect(() => assertValidEmailRateLimitPolicies(policies)).toThrow(
      RateLimitPolicyConfigError
    )
    expect(() => assertValidEmailRateLimitPolicies(policies)).toThrow(/send policy/)
    const check = emailRateLimitPolicyError(policies)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.error).toBeInstanceOf(RateLimitPolicyConfigError)
      expect(check.error.policy).toBe("email:send:recipient")
      expect(check.error.kind).toBe("email-send")
      expect(check.error.expected).toBe("deny")
      expect(check.error.actual).toBe("allow")
    }
  })
})

describe("auth rate-limit policy validation", () => {
  it("accepts the defaults", () => {
    expect(() => assertValidAuthRateLimitPolicies(defaultAuthRateLimitPolicies)).not.toThrow()
    expect(authRateLimitPolicyError(defaultAuthRateLimitPolicies)).toEqual({
      ok: true,
      value: undefined
    })
  })

  it("rejects a login policy that fails open", () => {
    const policies: AuthRateLimitPolicies = {
      ...defaultAuthRateLimitPolicies,
      loginRecipient: {
        ...defaultAuthRateLimitPolicies.loginRecipient,
        onStoreError: "allow"
      }
    }
    expect(() => assertValidAuthRateLimitPolicies(policies)).toThrow(RateLimitPolicyConfigError)
    expect(() => assertValidAuthRateLimitPolicies(policies)).toThrow(/auth policy/)
    const check = authRateLimitPolicyError(policies)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.error).toBeInstanceOf(RateLimitPolicyConfigError)
      expect(check.error._tag).toBe("RateLimitPolicyConfigError")
      expect(check.error.policy).toBe("auth:login:recipient")
      expect(check.error.kind).toBe("auth")
      expect(check.error.expected).toBe("deny")
      expect(check.error.actual).toBe("allow")
    }
  })
})
