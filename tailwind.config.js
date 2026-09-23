/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{html,tsx,ts}'],
  // Class-based, so the stored theme can override the OS preference.
  darkMode: 'class',
  theme: {
    extend: {
      /*
       * Semantic colours backed by the CSS variables in `src/assets/tailwind.css`.
       * They resolve per theme on their own, so `bg-surface` needs no
       * `dark:bg-…` twin. Every page uses these; the built-in `neutral`/`blue`
       * scales are left in Tailwind but nothing should reach for them.
       *
       * These are plain `var()` values, not `<alpha-value>` channel triples, so
       * the `/opacity` modifier does not work on them. Reach for the `-soft`
       * token instead of inventing a translucent variant.
       */
      colors: {
        ok: 'var(--vsub-ok)',
        warn: 'var(--vsub-warn)',
        danger: 'var(--vsub-danger)',
        accent: {
          DEFAULT: 'var(--vsub-accent)',
          hover: 'var(--vsub-accent-hover)',
          fg: 'var(--vsub-accent-fg)',
          soft: 'var(--vsub-accent-soft)',
          'soft-hover': 'var(--vsub-accent-soft-hover)',
          text: 'var(--vsub-accent-text)',
          label: 'var(--vsub-accent-label)',
        },
        panel: 'var(--vsub-panel)',
        surface: {
          DEFAULT: 'var(--vsub-surface)',
          hover: 'var(--vsub-surface-hover)',
          strong: 'var(--vsub-surface-strong)',
          raised: 'var(--vsub-raised)',
        },
        shelf: 'var(--vsub-shelf)',
        rail: 'var(--vsub-rail)',
        popover: 'var(--vsub-popover)',
        highlight: 'var(--vsub-highlight)',
        cue: {
          DEFAULT: 'var(--vsub-cue-bg)',
          text: 'var(--vsub-cue-text)',
        },
        fg: {
          DEFAULT: 'var(--vsub-fg)',
          body: 'var(--vsub-fg-body)',
          muted: 'var(--vsub-fg-muted)',
          subtle: 'var(--vsub-fg-subtle)',
          strong: 'var(--vsub-fg-strong)',
          quiet: 'var(--vsub-fg-quiet)',
          faint: 'var(--vsub-fg-faint)',
          disabled: 'var(--vsub-fg-disabled)',
        },
      },
      borderColor: {
        subtle: 'var(--vsub-border)',
        strong: 'var(--vsub-border-strong)',
        accent: 'var(--vsub-accent)',
        'accent-soft': 'var(--vsub-accent-border)',
        cue: 'var(--vsub-cue-border)',
        input: 'var(--vsub-input-border)',
        'input-border': 'var(--vsub-input-border)',
      },
      ringColor: {
        accent: 'var(--vsub-accent)',
        'accent-soft': 'var(--vsub-accent-border)',
      },
      /*
       * The typographic scale. `body` is the one that matters: conversation
       * text and the composer share it so a question and its answer line up.
       */
      fontSize: {
        body: ['13.5px', { lineHeight: '1.65' }],
        title: ['14px', { lineHeight: '1.35' }],
        control: ['12.5px', { lineHeight: '1.3' }],
        meta: ['11.5px', { lineHeight: '1.45' }],
        read: ['14px', { lineHeight: '1.78' }],
        quote: ['18px', { lineHeight: '1.6' }],
        stamp: ['9.5px', { lineHeight: '1.4', letterSpacing: '0.1em' }],
      },
      fontFamily: {
        serif: [
          'Newsreader',
          'Georgia',
          'Songti SC',
          'Source Han Serif SC',
          'Noto Serif SC',
          'STSong',
          'SimSun',
          'serif',
        ],
        // JetBrains Mono is used when the reader happens to have it installed;
        // the extension bundles no web font and loads none over the network.
        mono: [
          'JetBrains Mono',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'Liberation Mono',
          'monospace',
        ],
      },
      boxShadow: {
        // The composer dock lifts off the conversation without drawing a line.
        dock: '0 -1px 2px rgba(15, 23, 42, 0.04), 0 8px 24px -12px rgba(15, 23, 42, 0.18)',
        pill: '0 1px 2px rgba(15, 23, 42, 0.06)',
        pop: 'var(--vsub-shadow-pop)',
        plate: 'var(--vsub-shadow-plate)',
      },
    },
  },
  plugins: [],
};
