export type SectionIcon = {
  readonly paths: ReadonlyArray<string>
}

const icons: Record<string, SectionIcon> = {
  "getting-started": {
    paths: [
      "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z",
      "M10.2 8.4 15.8 12l-5.6 3.6V8.4Z"
    ]
  },
  core: {
    paths: [
      "M12 3 3 7.5 12 12l9-4.5L12 3Z",
      "M3 12l9 4.5 9-4.5",
      "M3 16.5 12 21l9-4.5"
    ]
  },
  runtime: {
    paths: ["M4.5 5h15v14h-15z", "m8 10 2.5 2.5L8 15", "M13 15h3.5"]
  },
  database: {
    paths: [
      "M4.5 6c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3-3.4 3-7.5 3-7.5-1.3-7.5-3Z",
      "M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6",
      "M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"
    ]
  },
  "client-sdk": {
    paths: ["m8 8-4 4 4 4", "m16 8 4 4-4 4", "m13.5 5-3 14"]
  },
  plugins: {
    paths: ["M9 3v5M15 3v5", "M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0V8Z", "M12 17v4"]
  },
  hooks: {
    paths: [
      "M10 13a5 5 0 0 0 7.5.5l2.5-2.5a5 5 0 0 0-7-7l-1.5 1.5",
      "M14 11a5 5 0 0 0-7.5-.5L4 13a5 5 0 0 0 7 7l1.5-1.5"
    ]
  },
  cron: {
    paths: [
      "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z",
      "M12 7.5V12l3 2"
    ]
  },
  storage: {
    paths: ["M4 13h16v5H4z", "M6 13 8 6h8l2 7", "M8 15.5h1"]
  },
  email: {
    paths: ["M3.5 6.5h17v11h-17z", "m4 7 8 6 8-6"]
  },
  operations: {
    paths: ["M4 18a8 8 0 1 1 16 0", "m12 18 4-5", "M12 18h.01"]
  },
  reference: {
    paths: [
      "M12 6.5C10 5 7.5 4.5 5 4.5v14c2.5 0 5 .5 7 2 2-1.5 4.5-2 7-2v-14c-2.5 0-5 .5-7 2Z",
      "M12 6.5v14"
    ]
  }
}

export function sectionIcon(path: string) {
  return icons[path]
}
