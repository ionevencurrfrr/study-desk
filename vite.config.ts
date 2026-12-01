import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],base:'./',worker:{format:'es'},build:{target:'es2022',chunkSizeWarningLimit:1100},server:{host:'127.0.0.1'}});
