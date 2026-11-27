/** @type {import('tailwindcss').Config} */
// Colours are CSS variables (RGB channels) defined in src/renderer/src/index.css, so the
// whole app switches between the dark "Cosy" theme (default) and the light theme by
// setting data-theme on <html>. `bg-card/50` style opacity modifiers keep working.
const v = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        sidebar: { DEFAULT: v('sidebar'), text: v('sidebar-text'), active: v('sidebar-active'), muted: v('sidebar-muted') },
        canvas: v('canvas'),
        panel: v('panel'),
        card: v('card'),
        raised: v('raised'),
        line: v('line'),
        ink: v('ink'),
        muted: v('muted'),
        zebra: v('zebra'),
        accent: { DEFAULT: v('accent'), ink: v('accent-ink'), soft: v('accent-soft'), dark: v('accent-dark'), tint: v('accent-tint') },
        danger: { DEFAULT: v('danger'), ink: v('danger-ink'), tint: v('danger-tint') },
        warning: { DEFAULT: v('warning'), tint: v('warning-tint') },
        success: { DEFAULT: v('success'), tint: v('success-tint') },
        info: { DEFAULT: v('info'), tint: v('info-tint') },
      },
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
      },
      borderRadius: { panel: '22px', card: '16px', tile: '14px' },
      fontSize: {
        label: ['11px', { lineHeight: '16px', letterSpacing: '0.05em' }],
      },
      boxShadow: {
        pop: '0 12px 40px -12px rgb(0 0 0 / 0.45)',
      },
    },
  },
  plugins: [],
};
