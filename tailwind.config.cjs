/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './web-dashboard/**/*.{html,ts,tsx}', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        mhxy: {
          bg: '#0c1017',
          surface: '#131924',
          panel: '#1a2232',
          border: '#263248',
          gold: '#eab308',
          silver: '#94a3b8',
          jade: '#10b981',
          crimson: '#ef4444',
          accent: '#3b82f6',
        },
      },
    },
  },
  plugins: [],
};
