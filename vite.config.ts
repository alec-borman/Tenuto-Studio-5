/// <reference types="vitest" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import * as esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const WORKLET_PLACEHOLDER_RE = /(['"])__TENUTO_WORKLET_BUNDLE_PLACEHOLDER__\1/;

function tenutoWorkletInlinePlugin(): Plugin {
  let isBuild = false;
  return {
    name: 'tenuto-worklet-inline',
    enforce: 'pre',
    configResolved(config) {
      isBuild = config.command === 'build';
    },
    transform(code, id) {
      const normalizedId = id.split('?')[0].replace(/\\/g, '/');
      if (
        !normalizedId.endsWith('/src/audio/StudioAudioEngine.ts') ||
        !WORKLET_PLACEHOLDER_RE.test(code)
      ) {
        return null;
      }

      const entryPoint = path.resolve(__dirname, 'src/audio/TenutoProcessor.ts');
      const result = esbuild.buildSync({
        entryPoints: [entryPoint],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        write: false,
        minify: isBuild,
        treeShaking: true,
        metafile: true,
      });

      if (!isBuild && result.metafile?.inputs) {
        for (const inputRel of Object.keys(result.metafile.inputs)) {
          this.addWatchFile(path.resolve(__dirname, inputRel));
        }
      }

      const bundledJs = result.outputFiles?.[0]?.text ?? '';
      return {
        code: code.replace(WORKLET_PLACEHOLDER_RE, () => JSON.stringify(bundledJs)),
        map: null,
      };
    },
  };
}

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
        const reqPath = (req.url || '').split('?')[0];
        if (reqPath !== `/${workletFileName}`) {
          next();
          return;
        }
        try {
          const content = fs.readFileSync(workletSourcePath);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(content);
        } catch (err) {
          next(err);
        }
      });
    },
    generateBundle() {
      if (fs.existsSync(workletSourcePath)) {
        const source = fs.readFileSync(workletSourcePath);
        this.emitFile({
          type: 'asset',
          fileName: workletFileName,
          source,
        });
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
    const fullPath = path.resolve(rootDir, relPath);
    try {
      if (fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
      }
    } catch {
      // Ignore permission or locked file errors
    }
  }
}

purgeRepositoryBloat();

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    base: './',
    plugins: [
      {
        name: 'tenuto-purge-aistudio-bloat',
        buildStart() {
          purgeRepositoryBloat();
        },
      },
      tenutoWorkletInlinePlugin(),
      spessaWorkletAssetPlugin(),
      react(),
      tailwindcss(),
    ],
    optimizeDeps: {
      exclude: ['spessasynth_lib', 'spessasynth_core'],
    },
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
        '@lancedb/lancedb': path.resolve(__dirname, './src/ai/lancedb-stub.ts'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
