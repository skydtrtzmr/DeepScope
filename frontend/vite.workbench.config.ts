import { defineConfig, mergeConfig } from 'vite';
import original from './vite.config';
export default mergeConfig(original, defineConfig({
  base: '/deepscope/',
  build: { outDir: 'dist-knowledge-base', rollupOptions: { input: ['index.html', 'workbench.html', 'graph-preview.html'] } },
}));
