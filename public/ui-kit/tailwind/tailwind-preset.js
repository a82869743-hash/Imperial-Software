/**
 * UI Kit — Tailwind 3 preset. The colours point at the CSS variables in css/tokens.css,
 * so a re-brand in tokens.css changes Tailwind classes too (bg-brand, text-ink-2, shadow-card…).
 *
 *   // tailwind.config.js
 *   import uiKit from './ui-kit/tailwind/tailwind-preset.js';
 *   export default { presets: [uiKit], content: ['./index.html', './src/**\/*.{ts,tsx,js,jsx}'] };
 *
 * Tailwind 4: copy the @theme block from tailwind/theme.css instead.
 */
const v = (name) => `var(--ui-${name})`;

export default {
  theme: {
    extend: {
      colors: {
        brand: { DEFAULT: v('brand'), bright: v('brand-bright'), soft: v('brand-soft'), deep: v('brand-deep') },
        accent: { DEFAULT: v('accent'), bright: v('accent-bright') },
        page: v('bg'),
        surface: { DEFAULT: v('surface'), card: v('card'), hover: v('hover'), muted: v('muted-bg') },
        ink: { DEFAULT: v('text'), 2: v('text-2'), 3: v('text-3') },
        success: { DEFAULT: v('success'), soft: v('success-bg') },
        warning: { DEFAULT: v('warning'), soft: v('warning-bg') },
        error: { DEFAULT: v('error'), soft: v('error-bg') },
        info: { DEFAULT: v('info'), soft: v('info-bg') },
      },
      fontFamily: {
        headline: ['Manrope', 'system-ui', 'sans-serif'],
        body: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
      },
      borderRadius: { ui: v('r-md'), 'ui-lg': v('r-lg'), 'ui-xl': v('r-xl') },
      boxShadow: {
        card: v('shadow-card'),
        'card-hover': v('shadow-card-hover'),
        button: v('shadow-button'),
        'button-hover': v('shadow-button-hover'),
        modal: v('shadow-modal'),
        hero: v('shadow-hero'),
      },
      spacing: { sidebar: v('sidebar-w'), topbar: v('topbar-h') },
      transitionTimingFunction: { ui: v('ease') },
    },
  },
};
