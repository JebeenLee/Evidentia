import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // ABI를 Hardhat 산출물(../artifacts)에서 직접 가져온다
    fs: { allow: ['..'] },
  },
})
