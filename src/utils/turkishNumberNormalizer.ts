const ONES = [
  "",
  "bir",
  "iki",
  "üç",
  "dört",
  "beş",
  "altı",
  "yedi",
  "sekiz",
  "dokuz",
];

const TENS = [
  "",
  "on",
  "yirmi",
  "otuz",
  "kırk",
  "elli",
  "altmış",
  "yetmiş",
  "seksen",
  "doksan",
];

const SCALES = ["", "bin", "milyon", "milyar", "trilyon", "katrilyon"];

const ORDINAL_MAP: Record<string, string> = {
  sıfır: "sıfırıncı",
  bir: "birinci",
  iki: "ikinci",
  üç: "üçüncü",
  dört: "dördüncü",
  beş: "beşinci",
  altı: "altıncı",
  yedi: "yedinci",
  sekiz: "sekizinci",
  dokuz: "dokuzuncu",
  on: "onuncu",
  yirmi: "yirminci",
  otuz: "otuzuncu",
  kırk: "kırkıncı",
  elli: "ellinci",
  altmış: "altmışıncı",
  yetmiş: "yetmişinci",
  seksen: "sekseninci",
  doksan: "doksanıncı",
  yüz: "yüzüncü",
  bin: "bininci",
  milyon: "milyonuncu",
  milyar: "milyarıncı",
  trilyon: "trilyonuncu",
  katrilyon: "katrilyonuncu",
};

function tripletToTurkish(n: number): string {
  const hundreds = Math.floor(n / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;
  const parts: string[] = [];

  if (hundreds === 1) {
    parts.push("yüz");
  } else if (hundreds > 1) {
    parts.push(ONES[hundreds], "yüz");
  }

  if (tens > 0) {
    parts.push(TENS[tens]);
  }

  if (ones > 0) {
    parts.push(ONES[ones]);
  }

  return parts.join(" ");
}

export function integerStringToTurkish(digitsRaw: string): string {
  const digits = digitsRaw.replace(/^0+/, "");
  if (!digits) {
    return "sıfır";
  }

  // Preserve leading zeros when string had multiple digits starting with 0 (e.g., "0526" -> "sıfır beş yüz yirmi altı")
  const leadingZerosCount = digitsRaw.length - digits.length;
  const prefixZeros =
    leadingZerosCount > 0 && digitsRaw.length > 1
      ? Array.from({ length: leadingZerosCount }, () => "sıfır").join(" ") + " "
      : "";

  const groups: number[] = [];
  for (let i = digits.length; i > 0; i -= 3) {
    const start = Math.max(0, i - 3);
    groups.push(Number(digits.slice(start, i)));
  }

  if (groups.length > SCALES.length) {
    return (
      prefixZeros +
      digits
        .split("")
        .map((d) => (d === "0" ? "sıfır" : ONES[Number(d)]))
        .join(" ")
    );
  }

  const words: string[] = [];
  for (let scaleIdx = groups.length - 1; scaleIdx >= 0; scaleIdx--) {
    const grp = groups[scaleIdx];
    if (grp === 0) continue;

    if (scaleIdx === 1 && grp === 1) {
      // Turkish says "bin", never "bir bin"
      words.push("bin");
    } else {
      const grpWords = tripletToTurkish(grp);
      if (scaleIdx > 0) {
        words.push(grpWords, SCALES[scaleIdx]);
      } else {
        words.push(grpWords);
      }
    }
  }

  return prefixZeros + words.join(" ").trim();
}

function applyTurkishSuffix(baseWords: string, suffixRaw: string): string {
  const suffix = suffixRaw.toLowerCase();
  if (!suffix) return baseWords;

  if (/^(inci|ncı|üncü|uncu|nci)$/.test(suffix)) {
    const tokens = baseWords.split(" ");
    const last = tokens[tokens.length - 1];
    tokens[tokens.length - 1] = ORDINAL_MAP[last] ?? `${last}${suffix}`;
    return tokens.join(" ");
  }

  const tokens = baseWords.split(" ");
  const last = tokens[tokens.length - 1];

  // Consonant softening for "dört" before vowel-initial suffixes (e.g., 114'e -> yüz on dörde, 4'er -> dörder)
  const startsWithVowel = /^[aeıioöuü]/i.test(suffix);
  if (last === "dört" && startsWithVowel) {
    tokens[tokens.length - 1] = `dörd${suffix}`;
    return tokens.join(" ");
  }

  tokens[tokens.length - 1] = `${last}${suffix}`;
  return tokens.join(" ");
}

function normalizeTurkishSegment(segment: string): string {
  let out = segment;

  // 0. Plus-minus notation with digits: e.g., ±1, +- 1, + - 1 -> "artı eksi bir"
  out = out.replace(
    /(^|[\s(\["'])(?:±|\+\s*[-−]|[-−]\s*\+)\s*(\d+)(?:'([a-zçğıöşüA-ZÇĞİÖŞÜ]+))?\b/g,
    (_m, lead: string, numStr: string, suffix?: string) => {
      const base = integerStringToTurkish(numStr);
      const spoken = suffix ? applyTurkishSuffix(base, suffix) : base;
      return `${lead}artı eksi ${spoken}`;
    }
  );

  // 1. Fractions with optional Turkish suffix: e.g., 360/114 -> "üç yüz altmış bölü yüz on dört", 360/114'e -> "... dörde"
  out = out.replace(
    /\b(\d+)\s*\/\s*(\d+)(?:'([a-zçğıöşüA-ZÇĞİÖŞÜ]+))?\b/g,
    (_m, numStr: string, denStr: string, suffix?: string) => {
      const left = integerStringToTurkish(numStr);
      const rightBase = integerStringToTurkish(denStr);
      const right = suffix ? applyTurkishSuffix(rightBase, suffix) : rightBase;
      return `${left} bölü ${right}`;
    }
  );

  // 2. Dot-grouped thousands (e.g., 6.236 or 1.000.000) with optional suffix
  out = out.replace(
    /\b(\d{1,3}(?:\.\d{3})+)(?:'([a-zçğıöşüA-ZÇĞİÖŞÜ]+))?\b/g,
    (_m, grouped: string, suffix?: string) => {
      const plain = grouped.replace(/\./g, "");
      const base = integerStringToTurkish(plain);
      return suffix ? applyTurkishSuffix(base, suffix) : base;
    }
  );

  // 3. Decimals with comma (no space after comma): e.g., 0,5 -> "sıfır virgül beş"
  out = out.replace(
    /\b(\d+),(\d+)(?:'([a-zçğıöşüA-ZÇĞİÖŞÜ]+))?\b/g,
    (_m, intPart: string, fracPart: string, suffix?: string) => {
      const left = integerStringToTurkish(intPart);
      const rightBase = integerStringToTurkish(fracPart);
      const right = suffix ? applyTurkishSuffix(rightBase, suffix) : rightBase;
      return `${left} virgül ${right}`;
    }
  );

  // 4. Integers with apostrophe Turkish suffix: e.g., 31'inci, 26'ncı, 53'üncü, 114'e, 180'er, 360'ı
  out = out.replace(
    /\b(\d+)'([a-zçğıöşüA-ZÇĞİÖŞÜ]+)\b/g,
    (_m, numStr: string, suffix: string) => {
      const base = integerStringToTurkish(numStr);
      return applyTurkishSuffix(base, suffix);
    }
  );

  // 5. Remaining standalone integers (e.g., 3118 -> "üç bin yüz on sekiz", 2938 -> "iki bin dokuz yüz otuz sekiz")
  out = out.replace(/\b(\d+)\b/g, (_m, numStr: string) =>
    integerStringToTurkish(numStr)
  );

  return out;
}

/**
 * Converts digits, fractions, decimals, and ordinal suffixes into natural Turkish words
 * strictly for TTS pronunciation. Arabic blocks are untouched.
 */
export function normalizeNumbersForTts(text: string): string {
  if (!text || !/\d/.test(text)) return text;

  // Preserve any Arabic runs untouched while normalizing Turkish/Latin text runs
  const parts = text.split(/([\u0600-\u06FF][\u0600-\u06FF\s،؛؟ـ0-9\u064B-\u065F\u0670\u06D6-\u06ED]*)/);
  return parts
    .map((part) => {
      if (!part) return part;
      if (/[\u0600-\u06FF]/.test(part)) return part;
      return normalizeTurkishSegment(part);
    })
    .join("");
}
