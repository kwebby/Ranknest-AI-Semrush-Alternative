/** Tailwind v4 runs entirely through its PostCSS plugin — no tailwind.config.js;
 *  the theme lives in app/globals.css under @theme. */
const config = {
  plugins: ["@tailwindcss/postcss"],
};

export default config;
