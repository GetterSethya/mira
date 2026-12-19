import type { BaseRuleMap,FieldDef,FieldsMap, RuleMap } from "@gettersethya/mira-client"
import type { FieldOperand,RuleBuilder } from "@gettersethya/mira-client"
import { makeRuleBuilder, toChainable } from "@gettersethya/mira-client"

type BaseSystemFieldDefs = {
  id:      FieldDef & { kind: "text" }
  created: FieldDef & { kind: "date" }
  updated: FieldDef & { kind: "date" }
  seqId:   FieldDef & { kind: "seqId" }
}

type AuthSystemFieldDefs = {
  id:            FieldDef & { kind: "text" }
  email:         FieldDef & { kind: "email" }
  emailVerified: FieldDef & { kind: "boolean" }
  created:       FieldDef & { kind: "date" }
  updated:       FieldDef & { kind: "date" }
  seqId:         FieldDef & { kind: "seqId" }
}

export interface RuleBinding {
  readonly _tag: "RuleBinding"
  readonly collectionName: string
  readonly ruleMap: RuleMap
}

export type ViewRuleMap = {
  list?: RuleMap["list"]
  view?: RuleMap["view"]
}

type AuthRuleBuilder<F extends FieldsMap> = RuleBuilder<F & AuthSystemFieldDefs> & {
  selfId(): FieldOperand<string, string>
}

type RuleMapResult = RuleMap | ViewRuleMap | BaseRuleMap

/**
 * The builder the shared callback contract accepts. One callback type cannot be
 * narrowed by the collection kind at the implementation boundary, so the
 * implementation passes a single builder that satisfies all three kinds: the
 * auth-shaped builder, because `selfId` is the only member the plain builders
 * lack. Each public overload still narrows the builder its caller sees.
 */
type AnyRuleBuilder<F extends FieldsMap> =
  AuthRuleBuilder<F> & RuleBuilder<F> & RuleBuilder<F & BaseSystemFieldDefs>

type AnyRuleCallback<F extends FieldsMap> = (R: AnyRuleBuilder<F>) => RuleMapResult

function collectRuleMap(result: RuleMapResult): RuleMap {
  const map: RuleMap = {}
  if (result.list !== undefined) map.list = result.list
  if (result.view !== undefined) map.view = result.view
  if ("create" in result && result.create !== undefined) map.create = result.create
  if ("update" in result && result.update !== undefined) map.update = result.update
  if ("delete" in result && result.delete !== undefined) map.delete = result.delete
  if ("manage" in result && result.manage !== undefined) map.manage = result.manage
  return map
}

function makeAnyRuleBuilder<F extends FieldsMap>(collectionName: string): AnyRuleBuilder<F> {
  return {
    ...makeRuleBuilder<F & AuthSystemFieldDefs>(),
    selfId(): FieldOperand<string, string> {
      return toChainable<string, string>({ kind: "authId", collection: collectionName })
    }
  }
}

export function defineRule<F extends FieldsMap>(
  collection: { name: string; fields: F; schema: { "x-collection-kind": "auth" } },
  cb: (R: AuthRuleBuilder<F>) => RuleMap
): RuleBinding

export function defineRule<F extends FieldsMap>(
  collection: { name: string; fields: F; schema: { "x-collection-kind": "view" } },
  cb: (R: RuleBuilder<F>) => ViewRuleMap
): RuleBinding

export function defineRule<F extends FieldsMap>(
  collection: { name: string; fields: F; schema: { "x-collection-kind": "base" } },
  cb: (R: RuleBuilder<F & BaseSystemFieldDefs>) => BaseRuleMap
): RuleBinding

export function defineRule<F extends FieldsMap>(
  collection: { name: string; fields: F; schema: { "x-collection-kind": string } },
  cb: AnyRuleCallback<F>
): RuleBinding {
  const ruleBuilder = makeAnyRuleBuilder<F>(collection.name)
  return { _tag: "RuleBinding", collectionName: collection.name, ruleMap: collectRuleMap(cb(ruleBuilder)) }
}
