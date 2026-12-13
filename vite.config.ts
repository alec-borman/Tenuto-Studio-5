/// <reference types="vitest" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

function spessaWorkletAssetPlugin(): Plugin {
  const workletFileName = 'spessasynth_processor.min.js';
  const workletSourcePath = path.resolve(
    __dirname,
    'node_modules/spessasynth_lib/dist/spessasynth_processor.min.js'
  );
  return {
    name: 'tenuto-spessasynth-worklet-asset',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] !== `/${workletFileName}`) return next();
        try {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(fs.readFileSync(workletSourcePath));
        } catch (err) {
          next(err);
        }
      });
    },
    generateBundle() {
      if (fs.existsSync(workletSourcePath)) {
        this.emitFile({ type: 'asset', fileName: workletFileName, source: fs.readFileSync(workletSourcePath) });
      }
    },
  };
}

const BLOAT_PATHS = [
  'public/assets/aistudio',
  'Case Study.md',
  'Nocturene and Protocol of the Glass Leviathan.txt',
  'proposal_delta.json',
  'session_state.tela',
  'tenuto_daw_architecture_specification.md',
  'tenuto_studio_5_6_0_architecture.md',
];

export function purgeRepositoryBloat(rootDir: string = __dirname): void {
  for (const relPath of BLOAT_PATHS) {
    try {
      fs.rmSync(path.resolve(rootDir, relPath), { recursive: true, force: true });
    } catch {
      // Ignore permission errors
    }
  }
}

purgeRepositoryBloat();

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    base: './',
    plugins: [
      { name: 'tenuto-purge-aistudio-bloat', buildStart: () => purgeRepositoryBloat() },
      spessaWorkletAssetPlugin(),
      react(),
      tailwindcss(),
    ],
    optimizeDeps: { exclude: ['spessasynth_lib', 'spessasynth_core'] },
    define: { 'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY) },
    resolve: { alias: { '@': path.resolve(__dirname, '.') } },
    server: { hmr: process.env.DISABLE_HMR !== 'true' },
  };
});
