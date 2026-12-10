import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

/**
 * The standalone page's development server and build (HLD-D 9.2, LLD 9.4). Workspace packages resolve to their sources.
 * `/foundry` is proxied to the Foundry named by UNFURL_FOUNDRY_URL (default http://127.0.0.1:7979) without the prefix,
 * so the standalone configuration's componentBaseUrl is "/foundry" in development; `vite preview` uses the same proxy.
 * The page's base path is Vite's `base` (`--base /<prefix>/` for a prefixed deployment); index.html loads the
 * deployment's foundry-config.js from it.
 */
export default defineConfig(({ mode }) => {
  const foundry = loadEnv(mode, process.cwd(), "UNFURL_").UNFURL_FOUNDRY_URL ?? process.env.UNFURL_FOUNDRY_URL ?? "http://127.0.0.1:7979";
  const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@unfurl/component-manifest": source("../../packages/component-manifest/src/index.ts"),
        "@unfurl/foundry-client": source("../../packages/foundry-client/src/index.ts"),
        "@unfurl/graph-layout": source("../../packages/graph-layout/src/index.ts"),
        "@unfurl/http-transport": source("../../packages/http-transport/src/index.ts"),
        "@unfurl/ui-contracts": source("../../packages/ui-contracts/src/index.ts")
      }
    },
    // The production page goes to build/standalone, apart from tsc's compiled modules in dist (LLD 9.4).
    build: { outDir: "build/standalone", emptyOutDir: true },
    server: {
      host: "127.0.0.1",
      port: 5174,
      proxy: { "/foundry": { target: foundry, changeOrigin: true, rewrite: path => path.replace(/^\/foundry/, "") } }
    }
  };
});
