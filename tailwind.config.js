/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        neo: {
          cream: '#FFFDF5',
          black: '#000000',
          accent: '#FF6B6B',
          secondary: '#FFD93D',
          muted: '#C4B5FD',
          ink: '#000000',
        },
      },
      fontFamily: {
        sans: ['Space Grotesk', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Space Grotesk', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        'neo-sm': '4px 4px 0px 0px #000',
        'neo': '8px 8px 0px 0px #000',
        'neo-md': '12px 12px 0px 0px #000',
        'neo-lg': '16px 16px 0px 0px #000',
        'neo-white': '4px 4px 0px 0px #fff',
        'neo-white-md': '8px 8px 0px 0px #fff',
      },
      borderRadius: {
        'none': '0px',
      },
      animation: {
        'spin-slow': 'spin 10s linear infinite',
      },
    },
  },
  plugins: [],
}
