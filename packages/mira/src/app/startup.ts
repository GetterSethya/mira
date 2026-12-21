import type { AnyCollectionDef } from "@gettersethya/mira-client"

import type { CronDef } from "@/cron/types.js"
import type { EmailTemplatesConfig } from "@/email/templates.js"
import type { StartupCheck } from "@/errors/startup.js"
import {
  DuplicateCronNameError,
  DuplicateRuleBindingError,
  EmailTemplateCollectionError,
  UnknownRuleCollectionError
} from "@/errors/startup.js"

import type { RuleBinding } from "./define-rule.js"

export interface AdminCollectionCreateWarning {
  readonly collection: string
  readonly message: string
}

const adminCollectionCreateWarningMessage = (name: string) =>
  `[mira] Admin collection "${name}" grants public create through its rules. ` +
  `Generic POST /api/collections/${name} and POST /api/collections/${name}/bulk ` +
  `allow unauthenticated account creation, and tokens from this collection bypass ` +
  `all collection rules. Plugin authors should remove the public create rule (for example ` +
  `create: R.public()) from its rules and create records through a plugin route that calls ` +
  `CollectionService with an admin context. Operators should shadow the collection through ` +
  `app config collections with a safe definition or disable the plugin.`

export function adminCollectionCreateWarnings(
  collections: ReadonlyArray<AnyCollectionDef>,
  adminNames: ReadonlyArray<string>
): ReadonlyArray<AdminCollectionCreateWarning> {
  const byName = new Map<string, AnyCollectionDef>()
  for (const collection of collections) {
    if (!byName.has(collection.name)) byName.set(collection.name, collection)
  }
  const seen = new Set<string>()
  const warnings: Array<AdminCollectionCreateWarning> = []

  for (const name of adminNames) {
    if (seen.has(name)) continue
    seen.add(name)
    const collection = byName.get(name)
    if (collection === undefined) continue
    if (collection.schema["x-collection-kind"] !== "auth") continue
    if (collection.schema["x-rules"]?.create?.op !== "public") continue
    warnings.push({ collection: name, message: adminCollectionCreateWarningMessage(name) })
  }

  return warnings
}

export function emailTemplateCollectionError(
  collections: ReadonlyArray<AnyCollectionDef>,
  config: EmailTemplatesConfig
): StartupCheck<undefined, EmailTemplateCollectionError> {
  const names = Object.keys(config.collections ?? {})
  if (names.length === 0) return { ok: true, value: undefined }
  const byName = new Map(collections.map((collection) => [collection.name, collection]))
  for (const name of names) {
    const collection = byName.get(name)
    if (collection === undefined) {
      const available = [...byName.keys()]
      return {
        ok: false,
        error: new EmailTemplateCollectionError({
          message:
            `emailTemplates.collections references unknown collection "${name}". ` +
            `Available collections: ${available.join(", ")}.`,
          collection: name,
          reason: "unknown",
          available
        })
      }
    }
    if (collection.schema["x-collection-kind"] !== "auth") {
      return {
        ok: false,
        error: new EmailTemplateCollectionError({
          message:
            `emailTemplates.collections key "${name}" is not an auth collection. ` +
            `Email template overrides apply only to auth collections.`,
          collection: name,
          reason: "not-auth"
        })
      }
    }
  }
  return { ok: true, value: undefined }
}

export function duplicateRuleBindingError(
  rules: ReadonlyArray<RuleBinding>
): StartupCheck<undefined, DuplicateRuleBindingError> {
  const seen = new Set<string>()
  for (const binding of rules) {
    if (seen.has(binding.collectionName)) {
      return {
        ok: false,
        error: new DuplicateRuleBindingError({
          message: `Duplicate rule binding for collection "${binding.collectionName}". Each collection may have at most one RuleBinding.`,
          collection: binding.collectionName
        })
      }
    }
    seen.add(binding.collectionName)
  }
  return { ok: true, value: undefined }
}

export function unknownRuleCollectionError(
  collections: ReadonlyArray<AnyCollectionDef>,
  rules: ReadonlyArray<RuleBinding>
): StartupCheck<undefined, UnknownRuleCollectionError> {
  const collectionNames = new Set(collections.map((collection) => collection.name))
  for (const binding of rules) {
    if (!collectionNames.has(binding.collectionName)) {
      const available = [...collectionNames]
      return {
        ok: false,
        error: new UnknownRuleCollectionError({
          message:
            `RuleBinding references unknown collection "${binding.collectionName}". ` +
            `Available collections: ${available.join(", ")}.`,
          collection: binding.collectionName,
          available
        })
      }
    }
  }
  return { ok: true, value: undefined }
}

export function cronNameError<R>(
  crons: ReadonlyArray<CronDef<R>>
): StartupCheck<undefined, DuplicateCronNameError> {
  const seen = new Set<string>()
  for (const def of crons) {
    if (seen.has(def.name)) {
      return {
        ok: false,
        error: new DuplicateCronNameError({
          message: `Duplicate cron name: "${def.name}". Cron names must be globally unique.`,
          cronName: def.name
        })
      }
    }
    seen.add(def.name)
  }
  return { ok: true, value: undefined }
}
