import {
  Apple,
  Baby,
  Bean,
  Beef,
  Cake,
  Candy,
  Carrot,
  Coffee,
  Cookie,
  Croissant,
  CupSoda,
  Egg,
  Fish,
  Flame,
  Milk,
  Package,
  Pill,
  Sandwich,
  ShowerHead,
  Snowflake,
  Soup,
  Sparkles,
  Star,
  Wheat,
  type LucideIcon,
} from 'lucide-react';

/** Soft pastel tiles (same in both themes; text on them is always dark). */
export const PASTELS = ['#CFE7C3', '#BFDCF3', '#E3CDF3', '#F6CAD3', '#F7DDB7', '#CDD4F8', '#F1E6A6', '#C3E8E2', '#F3D1BE', '#D9E5B4'] as const;
export const PASTEL_INK = '#16181A';

export const pastelFor = (index: number) => PASTELS[((index % PASTELS.length) + PASTELS.length) % PASTELS.length];

const ICONS: [RegExp, LucideIcon][] = [
  [/rice|grain|flour|atta|wheat|baking/i, Wheat],
  [/dhal|dal|pulse|bean|lentil|gram/i, Bean],
  [/milk|dairy|cheese|yogh|curd|butter/i, Milk],
  [/egg/i, Egg],
  [/fruit/i, Apple],
  [/veg|green|leaf/i, Carrot],
  [/tea|coffee/i, Coffee],
  [/drink|beverage|juice|soda|water/i, CupSoda],
  [/biscuit|cookie|snack|chip/i, Cookie],
  [/bread|bak|bun|pastry/i, Croissant],
  [/cake|dessert|ice/i, Cake],
  [/sweet|candy|choc|confection/i, Candy],
  [/meat|chicken|beef|pork|mutton|sausage/i, Beef],
  [/fish|sea|prawn|dry fish/i, Fish],
  [/frozen/i, Snowflake],
  [/spice|chilli|curry|masala/i, Flame],
  [/soup|noodle|pasta|instant/i, Soup],
  [/sugar|salt/i, Sparkles],
  [/clean|household|detergent|soap|wash/i, ShowerHead],
  [/personal|care|beauty|cosmetic|shampoo/i, Sparkles],
  [/baby|infant/i, Baby],
  [/pharm|medic|health/i, Pill],
  [/ready|deli|sandwich/i, Sandwich],
];

export function categoryIcon(name: string | null | undefined): LucideIcon {
  if (!name) return Package;
  return ICONS.find(([re]) => re.test(name))?.[1] ?? Package;
}

export const FavouritesIcon = Star;
