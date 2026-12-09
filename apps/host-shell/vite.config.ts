import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

/** The Foundry the development host reaches at /foundry (LLD-foundry-configurator-and-console 9.4). */
const foundryUrl = process.env.UNFURL_FOUNDRY_URL ?? "http://127.0.0.1:7979";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@unfurl/component-manifest": fileURLToPath(new URL("../../packages/component-manifest/src/index.ts", import.meta.url)),
      "@unfurl/fabric-scene-model": fileURLToPath(new URL("../../packages/fabric-scene-model/src/index.ts", import.meta.url)),
      "@unfurl/fabric-studio-webapp": fileURLToPath(new URL("../fabric-studio-webapp/src/index.ts", import.meta.url)),
      "@unfurl/fabric-validation-client": fileURLToPath(new URL("../../packages/fabric-validation-client/src/index.ts", import.meta.url)),
      "@unfurl/foundry-client": fileURLToPath(new URL("../../packages/foundry-client/src/index.ts", import.meta.url)),
      "@unfurl/foundry-webapp/manifest": fileURLToPath(new URL("../foundry-webapp/src/manifest.ts", import.meta.url)),
      "@unfurl/http-transport": fileURLToPath(new URL("../../packages/http-transport/src/index.ts", import.meta.url)),
      "@unfurl/graph-layout": fileURLToPath(new URL("../../packages/graph-layout/src/index.ts", import.meta.url)),
      "@unfurl/theme-engine": fileURLToPath(new URL("../../packages/theme-engine/src/index.ts", import.meta.url)),
      "@unfurl/three-renderer": fileURLToPath(new URL("../../packages/three-renderer/src/index.ts", import.meta.url)),
      "@unfurl/ui-contracts": fileURLToPath(new URL("../../packages/ui-contracts/src/index.ts", import.meta.url)),
      "@unfurl/visual-manifest": fileURLToPath(new URL("../../packages/visual-manifest/src/index.ts", import.meta.url))
    }
  },
  build: {
    chunkSizeWarningLimit: 700
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/studio": "http://127.0.0.1:7878",
      "/foundry": { target: foundryUrl, changeOrigin: true, rewrite: path => path.replace(/^\/foundry/, "") }
    }
  },
  preview: {
    host: "127.0.0.1",
    port: 4173
  }
});
