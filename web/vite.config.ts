import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The site is a small single-page app; the Fastify server (src/web/static.ts) serves dist/web with a fallback for the page routes.
export default defineConfig({
  root: here("."),
  publicDir: here("public"),
  plugins: [react()],
  // The product name lives only in src/brand.ts (one-file rename): the pages import it from there.
  resolve: { alias: { "@brand": here("../src/brand.ts") } },
  build: {
    outDir: here("../dist/web"),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: true,
    // The API comes from the Fastify dev server (npm run dev).
    proxy: { "/api": { target: `http://127.0.0.1:${process.env.PORT ?? "8080"}` } },
  },
});
