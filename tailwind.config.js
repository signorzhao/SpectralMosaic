/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // 保留旧的颜色以兼容
        'spectral': {
          low: '#ef4444',
          mid: '#22c55e',
          high: '#3b82f6',
        },
        'dark': {
          bg: '#09090b',
          surface: '#18181b',
          border: '#27272a',
          text: '#fafafa',
          muted: '#a1a1aa',
        }
      },
    },
  },
  plugins: [],
}
