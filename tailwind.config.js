/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{html,tsx,ts}'],
  // Class-based, so the stored theme can override the OS preference.
  darkMode: 'class',
  theme: { extend: {} },
  plugins: [],
};
