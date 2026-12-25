/**
 * "Singlish" search: find Sinhala product names by typing them with English letters (seeni → සීනි, parippu → පරිප්පු).
 *
 * Sinhala names are spelt out in Latin letters (romanizeSinhala), then both that and what the cashier typed are folded
 * the same way (phoneticKey), so the usual spelling variations meet: ee/i, oo/u, w/v, th/t, doubled letters, ae/a, e/i.
 */

const HAL = '\u0DCA'; // ් — no vowel after the consonant
const JOINERS = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Consonants; letters that sound alike share a Latin letter (aspirated / retroflex / dental forms). */
const CONSONANTS: Record<string, string> = {
  ක: 'k', ඛ: 'k', ග: 'g', ඝ: 'g', ඞ: 'n', ඟ: 'ng',
  ච: 'c', ඡ: 'c', ජ: 'j', ඣ: 'j', ඤ: 'n', ඥ: 'n', ඦ: 'nj',
  ට: 't', ඨ: 't', ඩ: 'd', ඪ: 'd', ණ: 'n', ඬ: 'nd',
  ත: 't', ථ: 't', ද: 'd', ධ: 'd', න: 'n', ඳ: 'nd',
  ප: 'p', ඵ: 'p', බ: 'b', භ: 'b', ම: 'm', ඹ: 'mb',
  ය: 'y', ර: 'r', ල: 'l', ළ: 'l', ව: 'v',
  ශ: 's', ෂ: 's', ස: 's', හ: 'h', ෆ: 'f',
};

/** Vowel letters at the start of a syllable. */
const VOWELS: Record<string, string> = {
  අ: 'a', ආ: 'a', ඇ: 'a', ඈ: 'a', ඉ: 'i', ඊ: 'i', උ: 'u', ඌ: 'u', ඍ: 'ru', ඎ: 'ru', ඏ: 'lu', ඐ: 'lu',
  එ: 'e', ඒ: 'e', ඓ: 'ai', ඔ: 'o', ඕ: 'o', ඖ: 'au',
};

/** Vowel signs after a consonant (they replace its built-in "a"). */
const SIGNS: Record<string, string> = {
  '\u0DCF': 'a', '\u0DD0': 'a', '\u0DD1': 'a', // ා ැ ෑ
  '\u0DD2': 'i', '\u0DD3': 'i', // ි ී
  '\u0DD4': 'u', '\u0DD6': 'u', // ු ූ
  '\u0DD8': 'ru', '\u0DF2': 'ru', '\u0DDF': 'lu', '\u0DF3': 'lu', // ෘ ෲ ෟ ෳ
  '\u0DD9': 'e', '\u0DDA': 'e', '\u0DDB': 'ai', // ෙ ේ ෛ
  '\u0DDC': 'o', '\u0DDD': 'o', '\u0DDE': 'au', // ො ෝ ෞ
};

const OTHERS: Record<string, string> = { '\u0D82': 'n', '\u0D83': 'h' }; // ං ඃ

export const hasSinhala = (s: string) => /[\u0D80-\u0DFF]/.test(s);

/** Sinhala script → Latin letters (lower case). Everything else (English, digits, spaces) is kept. */
export function romanizeSinhala(text: string): string {
  const s = text.normalize('NFC').replace(JOINERS, '').toLowerCase();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const cons = CONSONANTS[ch];
    if (cons !== undefined) {
      out += cons;
      const next = s[i + 1];
      if (next === HAL) i++;
      else if (next !== undefined && SIGNS[next] !== undefined) {
        out += SIGNS[next];
        i++;
      } else out += 'a';
      continue;
    }
    out += VOWELS[ch] ?? SIGNS[ch] ?? OTHERS[ch] ?? (ch === HAL ? '' : ch);
  }
  return out;
}

/**
 * Fold Latin text so Singlish spelling variants compare equal. Used on both sides: romanised product names and what
 * was typed. "seeni" / "sini", "thee" / "the", "karawala" / "karavala", "parippu" / "paripu" each give one key.
 */
export function phoneticKey(latin: string): string {
  return latin
    .toLowerCase()
    .replace(/ae|aa/g, 'a')
    .replace(/ee|ii/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/ph/g, 'p')
    .replace(/bh/g, 'b')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/jh/g, 'j')
    .replace(/ck/g, 'k')
    // prenasal sounds are spelt either way: ඉගුරු / "inguru", ඇඹුල් / "abul"
    .replace(/ng/g, 'g')
    .replace(/nd/g, 'd')
    .replace(/mb/g, 'b')
    .replace(/w/g, 'v')
    .replace(/q/g, 'k')
    .replace(/z/g, 's')
    .replace(/e/g, 'i')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The phonetic key of a Sinhala (or mixed) name. */
export const sinhalaKey = (name: string) => phoneticKey(romanizeSinhala(name));
