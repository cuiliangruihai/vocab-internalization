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
        sans: ['Space Grotesk', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Space Grotesk', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        'soft-sm': '0 4px 12px rgba(32, 68, 48, 0.05)',
        'soft': '0 12px 32px rgba(32, 68, 48, 0.05)',
        'soft-md': '0 16px 36px rgba(32, 68, 48, 0.07)',
        'soft-lg': '0 22px 48px rgba(32, 68, 48, 0.08)',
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
