import { NodePlatform, SqliteDatabase } from "@gettersethya/mira"

import { serveBenchmark } from "./server.ts"

serveBenchmark({ preset: NodePlatform, database: SqliteDatabase })
