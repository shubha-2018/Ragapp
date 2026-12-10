/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,ts,jsx,tsx,md,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "#101817",
        paper: "#f6f3ec",
        sand: "#efe9dd",
        card: "#ffffff",
        line: "#e2dbcc",
        accent: "#c2410c",
        accent2: "#ea580c",
        deep: "#0f2b24",
        deep2: "#12352e",
        muted: "#5d6b63",
      },
      fontFamily: {
        sans: [
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "sans-serif",
        ],
        display: ['Georgia', '"Iowan Old Style"', '"Times New Roman"', 'serif'],
      },
    },
  },
  plugins: [],
};
