/** @type {import('tailwindcss').Config} */
// Colours are CSS variables (RGB channels) defined in src/renderer/src/index.css, so the
// whole app switches between the light theme (default) and the dark theme by setting
// data-theme on <html>. `bg-card/50` style opacity modifiers keep working.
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
        /** main action colour: near-black in light, blue in dark */
        primary: { DEFAULT: v('primary'), ink: v('primary-ink') },
      },
      fontFamily: {
        sans: ['Poppins', '"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
      },
      borderRadius: { panel: '24px', card: '18px', tile: '14px' },
      fontSize: {
        label: ['12px', { lineHeight: '16px', letterSpacing: '0.01em' }],
      },
      boxShadow: {
        pop: '0 24px 60px -24px rgb(20 18 30 / 0.35)',
      },
    },
  },
  plugins: [],
};
