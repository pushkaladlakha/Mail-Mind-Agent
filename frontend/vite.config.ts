// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

const local = process.env.MAILMIND_MODE === "local";

export default defineConfig({
  vite: {
    define: { "import.meta.env.VITE_MAILMIND_MODE": JSON.stringify(local ? "local" : "hosted") },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  nitro: local
    ? {
        preset: "node-server",
        output: {
          dir: ".mailmind-local",
          publicDir: ".mailmind-local/public",
          serverDir: ".mailmind-local/server",
        },
      }
    : {
        preset: "vercel",
        output: {
          dir: ".vercel/output",
          publicDir: ".vercel/output/static",
          serverDir: ".vercel/output/functions/__server.func",
        },
      },
});
