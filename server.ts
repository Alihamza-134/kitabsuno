import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

async function startServer() {
  const app = express();

  // Serve PDF.js decoders (JBIG2/OpenJPEG WASM, CMaps, ICCs, standard fonts)
  const pdfjsRoot = path.resolve(__dirname, "node_modules/pdfjs-dist");
  for (const sub of ["wasm", "cmaps", "standard_fonts", "iccs"]) {
    const dirPath = path.join(pdfjsRoot, sub);
    if (fs.existsSync(dirPath)) {
      app.use(
        `/pdfjs/${sub}`,
        express.static(dirPath, {
          maxAge: "7d",
          setHeaders: (res, filePath) => {
            if (filePath.endsWith(".wasm")) {
              res.setHeader("Content-Type", "application/wasm");
            }
          },
        })
      );
    }
  }

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const hmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        ...(hmrDisabled ? { hmr: false } : {}),
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Build output not found. Run npm run build.");
      }
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`KitabSuno local static server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
