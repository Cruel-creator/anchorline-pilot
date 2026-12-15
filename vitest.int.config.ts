import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Integration suite: may reach the network and the database. Loads .env.local
// (values are never logged) through tests/load-env.ts.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts"],
    exclude: ["node_modules/**"],
    setupFiles: ["./tests/load-env.ts"],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 120000,
  },
});
