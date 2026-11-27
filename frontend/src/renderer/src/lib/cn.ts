import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Teach tailwind-merge about our custom tokens. Without this, `text-label` (a font size)
// is treated as a colour and silently dropped when combined with `text-muted`.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['label'] }],
      rounded: [{ rounded: ['panel', 'card', 'tile'] }],
      shadow: [{ shadow: ['pop'] }],
    },
  },
});

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
