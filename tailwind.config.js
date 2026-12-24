/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        ui: {
          cream: 'rgb(var(--ui-canvas-rgb) / <alpha-value>)',
          black: 'rgb(var(--ui-ink-rgb) / <alpha-value>)',
          accent: 'rgb(var(--ui-accent-rgb) / <alpha-value>)',
          secondary: 'rgb(var(--ui-secondary-rgb) / <alpha-value>)',
          muted: 'rgb(var(--ui-muted-rgb) / <alpha-value>)',
          ink: 'rgb(var(--ui-ink-rgb) / <alpha-value>)',
        },
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Text', 'Helvetica Neue', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'sans-serif'],
        display: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Text', 'Helvetica Neue', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'sans-serif'],
        serif: ['Georgia', 'Iowan Old Style', 'Times New Roman', 'Songti SC', 'serif'],
      },
      boxShadow: {
        'soft-sm': 'var(--studio-shadow-subtle, none)',
        'soft': 'var(--studio-shadow-card, none)',
        'soft-md': 'var(--studio-shadow-card, none)',
        'soft-lg': 'var(--studio-shadow-elevated, none)',
        'soft-white': '0 8px 24px rgba(255, 255, 255, 0.5)',
        'soft-white-md': '0 12px 32px rgba(255, 255, 255, 0.6)',
      },
      borderRadius: {
        'none': '0px',
      },
      animation: {
        'spin-slow': 'spin var(--studio-motion-spin-slow) var(--studio-ease-linear) infinite',
      },
    },
  },
  plugins: [],
}
