import { defineConfig } from "vitest/config";

// Two projects: the server (node) and the web pages (happy-dom, web/vitest.config.ts). `npx vitest run` runs both.
export default defineConfig({
  test: {
    projects: [
      { test: { name: "server", include: ["test/**/*.test.ts"], environment: "node" } },
      "web/vitest.config.ts",
    ],
  },
});
