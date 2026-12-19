import { BunPlatform, BunSqliteDatabase } from "@gettersethya/mira/bun"

import { serveBenchmark } from "./server.ts"

serveBenchmark({ preset: BunPlatform, database: BunSqliteDatabase })
