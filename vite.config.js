import { defineConfig } from 'vite'

export default defineConfig({
  // 这两个包内部用 new URL('*.wasm', import.meta.url) 取 wasm，
  // 交给 Vite 预打包会算错路径，开发模式下直接排除
  optimizeDeps: {
    exclude: ['@jsquash/oxipng', '@jsquash/jpeg']
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8899',
      '/media': 'http://127.0.0.1:8899'
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: 'index.html',
        m: 'm.html'
      }
    }
  },
  // 压缩 Worker 里会动态 import 编码器（要拆包），所以必须是 ES 模块格式
  worker: {
    format: 'es'
  }
})
