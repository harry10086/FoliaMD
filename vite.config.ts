import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

const host = process.env.TAURI_DEV_HOST;

/**
 * Keep only `.woff2` entries in KaTeX `@font-face` rules so legacy `.woff` / `.ttf`
 * fallbacks (~800 KB uncompressed) are neither referenced nor bundled into `dist/`.
 * All Tauri desktop targets (WebView2, WKWebView, WebKitGTK) natively support WOFF2.
 */
function katexWoff2Only(): Plugin {
  return {
    name: "folia-katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (id.replace(/\\/g, "/").endsWith("/katex/dist/katex.min.css")) {
        const pruned = code.replace(
          /,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g,
          ""
        );
        return { code: pruned, map: null };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [katexWoff2Only(), vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
        protocol: "ws",
        host,
        port: 1421,
      }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: ["es2021", "chrome105", "safari14"],
    rollupOptions: {
      output: {
        manualChunks: {
          codemirror: [
            "@codemirror/state",
            "@codemirror/view",
            "@codemirror/language",
            "@codemirror/commands",
            "@codemirror/search",
            "@codemirror/autocomplete",
            "@codemirror/lang-markdown",
            "@codemirror/merge",
          ],
        },
      },
    },
  },
});

