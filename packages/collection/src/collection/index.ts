/**
 * Collection definition system.
 *
 * Provides builders for defining collections (base, auth, view), their fields,
 * indexes, and byte-size helpers. The primary entry points are:
 *
 * - `BaseCollection.define()` — standard CRUD collections
 * - `AuthCollection.define()` — auth/user collections with system fields
 * - `ViewCollection.define()` — read-only SQL view collections
 * - `Field.*()` — field type builders
 * - `Index.*()` — index builders
 * - `Bytes.*` — human-readable byte size constants
 */

export type { AuthCollectionBuilder } from "./auth.js"
export { AuthCollection } from "./auth.js"
export type { BaseCollectionBuilder } from "./base.js"
export { BaseCollection } from "./base.js"
export { Bytes } from "./bytes.js"
export { ValidationError, ViewCollectionConfigError } from "./errors.js"
export { Field } from "./field.js"
export { Index } from "./index-builder.js"
export type {
  AnyAuthCollectionDef,
  AuthConfig,
  AuthCreateExtras,
  AuthCreateInput,
  AuthLoginOtpVerifyInput,
  AuthOtpLoginInput,
  AuthOtpRequestInput,
  AuthOtpRequestResult,
  AuthResendLoginOtpInput,
  AuthUpdateCreds,
  AuthUpdateInput,
  AuthVerificationEnvelope,
  AuthWithPasswordResult,
  CollectionKind,
  ConfirmEmailChangeInput,
  ConfirmEmailChangeResult,
  CreateInput,
  FileKeys,
  InferCreateInput,
  InferMutationInput,
  InferRecord,
  PasswordResetInput,
  PasswordResetRequestInput,
  RegisterInput,
  RegisterResult,
  RelationKeys,
  RequestEmailChangeInput,
  SelectableKeys,
  UpdateInput,
  VerifyEmailInput,
  VerifyEmailRequestInput,
  VerifyEmailResult,
  WithExpand,
  WithSelect
} from "./infer.js"
export type { StartupCheck } from "./startup-check.js"
export { failStartupCheck, runStartupCheck } from "./startup-check.js"
export type { AnyCollectionDef, CollectionSchema, FieldDef, FieldsMap, LiteralTextConstraintKind } from "./types.js"
export type { ViewCollectionBuilder } from "./view.js"
export { viewCollectionConfigError, ViewCollection } from "./view.js"
