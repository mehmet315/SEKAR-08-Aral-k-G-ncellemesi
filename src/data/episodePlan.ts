export type VisualPreset =
  | "verse-hook-26-31"
  | "ruler-to-circle-units"
  | "circle-proportion-scale"
  | "nuzul-to-circle-merged"
  | "inner-circle-360-necm"
  | "inner-to-outer-360-rays"
  | "final-sekar-360-div-114"
  | "sekar-top-tasdik-bakara"
  | "sekar-top-fevkaha-value"
  | "sekar-top-belief-outro";

export interface WordEmphasis {
  word: string;
  color: string;
  startRatio: number;
  endRatio: number;
}

export interface CharacterAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export interface TimedWordSpan {
  word: string;
  startSec: number;
  endSec: number;
  startRatio: number;
  endRatio: number;
  startChar?: number;
  endChar?: number;
}

export interface VerseLineItem {
  verseNumber: string;
  arabic: string;
  turkish: string;
  neonNumber?: boolean;
}

export interface NarrationSegment {
  kind: "narrator" | "verse";
  text: string;
  customLabel?: string;
  voiceIdOverride?: string;
  speedOverride?: number;
  verseRef?: string;
  verseArabic?: string;
  verseTurkish?: string;
  verseLines?: VerseLineItem[];
  emphasisWords?: WordEmphasis[];
  keepTurkishDock?: boolean;
  visualPhase?: string;
  pauseBeforeSec?: number;
  pauseAfterSec?: number;
  internalPauseAfterPhrase?: {
    phrase: string;
    pauseSec: number;
  };
  compactInternalPauses?: boolean;
  audioCleared?: boolean;
}

export interface ActiveVerseDisplay {
  verseRef: string;
  verseArabic?: string;
  verseTurkish: string;
  verseLines?: VerseLineItem[];
  emphasisWords?: WordEmphasis[];
  wordTimings?: TimedWordSpan[];
  segmentProgress: number;
  hasArabicAudio: boolean;
  keepTurkishDock?: boolean;
  visualPhase?: string;
}

export interface VideoScene {
  id: string;
  index: number;
  partLabel: string;
  title: string;
  kicker: string;
  visualPreset: VisualPreset;
  stylePrompt: string;
  narration: string;
  subtitleText: string;
  defaultDurationSec: number;
  highlightMetric: string;
  voiceIdOverride?: string;
  speedOverride?: number;
  hideWatermark?: boolean;
  showCornerSekar?: boolean;
  audioCleared?: boolean;
  segments?: NarrationSegment[];
}

export type NarratorVoiceId = string;

export interface NarratorVoiceOption {
  id: NarratorVoiceId;
  label: string;
  tone: string;
}

export const ENV_VOICE_ID_TOKEN = "env";
export const DEFAULT_VOICE_ID: NarratorVoiceId = ENV_VOICE_ID_TOKEN;

export const MIN_TTS_SPEED = 0.7;
export const MAX_TTS_SPEED = 1.2;
export const DEFAULT_TTS_SPEED = 1.0;
export const TTS_SPEED_STEP = 0.05;

export function normalizeTtsSpeed(rawSpeed?: number | null): number {
  if (typeof rawSpeed !== "number" || !Number.isFinite(rawSpeed)) {
    return DEFAULT_TTS_SPEED;
  }
  const clamped = Math.min(MAX_TTS_SPEED, Math.max(MIN_TTS_SPEED, rawSpeed));
  return Math.round(clamped * 100) / 100;
}

export function resolveVerseVoice(mainVoice: NarratorVoiceId): NarratorVoiceId {
  return mainVoice;
}

export const SEKAR_18_DIGITS = "315789473684210526";
export const SEKAR_FULL_NUMBER = SEKAR_18_DIGITS;

export interface ParsedNarration {
  spokenText: string;
  bulletItems: string[];
}

const BULLET_LINE_REGEX = /^\s*\[madde\]\s*(.*)$/i;

export function parseNarrationWithBullets(narration: string): ParsedNarration {
  const lines = narration.split(/\r?\n/);
  const spokenParts: string[] = [];
  const bulletItems: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = trimmed.match(BULLET_LINE_REGEX);
    if (match) {
      const content = match[1].trim();
      if (content) {
        bulletItems.push(content);
        spokenParts.push(content);
      }
    } else {
      spokenParts.push(trimmed);
    }
  }

  return {
    spokenText: spokenParts.join(" "),
    bulletItems,
  };
}

export const UNIFORM_STYLE_PROMPT =
  "Ağırbaşlı, derin bas erkek belgesel anlatıcısı sesiyle oku; tonlama, vurgu, hız ve duygu seviyesini her cümlede birebir aynı tut, ses perdesini yükseltip alçaltma.";

export const VERSE_RECITATION_STYLE_PROMPT = UNIFORM_STYLE_PROMPT;

export const ARABIC_VERSE_STYLE_PROMPT =
  "Recite the following Classical Arabic text aloud clearly in Fusha with a calm, deep, measured male voice. Pronounce every word cleanly without adding extra words.";

export const EPISODE_1_SCENES: VideoScene[] = [
  // =========================================================================
  // SAHNE 01: AÇILIŞ (MÜDDESSİR 31 - BAKARA 26, SEKAR 18->39->23 & 360/114)
  // =========================================================================
  {
    id: "scene-1",
    index: 1,
    partLabel: "BÖLÜM 01 · AÇILIŞ & SEKAR SABİTİ",
    title: "Açılış: Müddessir 31 - Bakara 26 ve Sekar",
    kicker: "Sahne 01 · Açılış",
    visualPreset: "verse-hook-26-31",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا
"Allah bu örnekle ne demek istedi."
Bu cümle, Kur'an-ı Kerim'de yalnızca Müddessir Suresi'nin 31 ve Bakara Suresi'nin yirmi altıncı ayetlerinde geçer.
Aynı cümle Kur'an'da sadece iki yerde, üstelik harfi harfine aynı geçiyorsa, burada bir hikmet aramak gerektir. Bu hikmet, ayetlerin sıra numaraları olan otuzbir ve yirmialtıdır. Bu sayılar, Kur'an'ı altı bin iki yüz otuz altı ayet olarak kilitleyen ve 31 ile başlayıp 26 ile biten onsekiz basamaklı şu sayının ilk ve son basamaklarıdır.
Bu sayı, bir çemberin çevresi veya iç açılar toplamı olarak kabul edilen 360 sayısının, Kur'an'ın sure sayısı olan yüz on dörde bölümünün sonucudur. On sekiz basamaklıdır ve her on dokuzuncu basamakta bir döngüsel olarak kendini tekrarlar.
On dokuzun katı olmayan herhangi bir sayıyı on dokuza böldüğünüzde, bir kaç basamak sonra önce bu sayının bir bölümü ortaya çıkar. Sayının son basamakları yani 26 sayısı görüldükten sonra, yine en baştan 31 ile başlayarak sürekli kendini tekrarlar . Ve sayı 18 basamak olduğu için, bu döngü her on dokuz basamakta bir gerçekleşir.
Veya ondokuzun katı olmayan başka bir sayı on dokuza bölündüğünde de benzer bir model görünür.
Müddessir Suresi'nde bu sayı Sekar olarak tanıtılır. 19 sayısıyla olan matematiksel bağlantısı sebebiyle ona ayrıca on dokuz da denilmiştir. "Sekarın ne olduğunu bilir misin." "Üzerinde ondokuz vardır." Müddessir 27 ve otuz.
Sayıya Kur'an'da verilen isimleri de gördükten sonra asıl konumuza dönelim. Bu işlemdeki yüz on dördün Kur'an'ın sure sayısı olduğunu biliyoruz. Peki bu 360 nereden geldi?
Bu 360 bizim seçtiğimiz bir sayı mı, modern matematikten ödünç alınmış bir sayı mı, yoksa modern matematiğin vahiy kitaplarından çaldığı bir sayı mı?
Şimdi doğal matematiksel ilkelere bağlı kalarak Kur'an-ı Kerim üzerinde bu üçyüzatmış sayısına nasıl ulaştığımızı ve bu sayının ve Sekar'ın Kur'an'ı altı bin iki yüz otuz altı ayet olarak nasıl mühürlediğini görelim.`,
    subtitleText:
      "Müddessir 31 - Bakara 26: 360 / 114 işlemiyle ilk basamakları 31, son basamakları 26 olan 18 basamaklı devirli Sekar sayısına ulaşıyoruz.",
    defaultDurationSec: 188.8,
    highlightMetric: "Müddessir 31 - Bakara 26 · 3.15789473684210526",
    hideWatermark: true,
    segments: [
      {
        kind: "verse",
        text: "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا",
        verseRef: "Müddessir 31 - Bakara 26",
        verseLines: [
          {
            verseNumber: "",
            arabic: "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا",
            turkish: '"...Allah bu örnekle ne demek istedi?..."',
            neonNumber: false,
          },
        ],
        emphasisWords: [
          { word: "örnekle", color: "#F97316", startRatio: 0.12, endRatio: 0.52 },
        ],
        keepTurkishDock: false,
        visualPhase: "s1-arabic-open",
        pauseAfterSec: 0.45,
      },
      {
        kind: "verse",
        text: "\"Allah bu örnekle ne demek istedi.\"",
        verseRef: "Müddessir 31 - Bakara 26",
        verseLines: [
          {
            verseNumber: "",
            arabic: "مَاذَا أَرَادَ اللَّهُ بِهَٰذَا مَثَلًا",
            turkish: '"...Allah bu örnekle ne demek istedi?..."',
            neonNumber: false,
          },
        ],
        emphasisWords: [
          { word: "örnekle", color: "#F97316", startRatio: 0.12, endRatio: 0.52 },
        ],
        keepTurkishDock: false,
        visualPhase: "s1-turkish-trans",
        pauseAfterSec: 0.55,
      },
      {
        kind: "narrator",
        text: "Bu cümle, Kur'an-ı Kerim'de yalnızca Müddessir Suresi'nin 31 ve Bakara Suresi'nin yirmi altıncı ayetlerinde geçer.",
        visualPhase: "s1-verse-ref",
        pauseAfterSec: 1.35,
      },
      {
        kind: "narrator",
        text: "Aynı cümle Kur'an'da sadece iki yerde, üstelik harfi harfine aynı geçiyorsa, burada bir hikmet aramak gerektir. Bu hikmet, ayetlerin sıra numaraları olan otuzbir ve yirmialtıdır. Bu sayılar, Kur'an'ı altı bin iki yüz otuz altı ayet olarak kilitleyen ve 31 ile başlayıp 26 ile biten onsekiz basamaklı şu sayının ilk ve son basamaklarıdır.",
        visualPhase: "s1-wisdom",
        pauseAfterSec: 1.0,
      },
      {
        kind: "narrator",
        text: "Bu sayı, bir çemberin çevresi veya iç açılar toplamı olarak kabul edilen 360 sayısının, Kur'an'ın sure sayısı olan yüz on dörde bölümünün sonucudur. On sekiz basamaklıdır ve her on dokuzuncu basamakta bir döngüsel olarak kendini tekrarlar.",
        visualPhase: "s1-explain-360-114",
        internalPauseAfterPhrase: {
          phrase: "On sekiz basamaklıdır",
          pauseSec: 1.0,
        },
        pauseAfterSec: 4.5,
      },
      {
        kind: "narrator",
        text: "On dokuzun katı olmayan herhangi bir sayıyı on dokuza böldüğünüzde, bir kaç basamak sonra önce bu sayının bir bölümü ortaya çıkar. Sayının son basamakları yani 26 sayısı görüldükten sonra, yine en baştan 31 ile başlayarak sürekli kendini tekrarlar . Ve sayı 18 basamak olduğu için, bu döngü her on dokuz basamakta bir gerçekleşir.",
        visualPhase: "s1-div24-19",
        pauseAfterSec: 1.5,
      },
      {
        kind: "narrator",
        text: "Veya ondokuzun katı olmayan başka bir sayı on dokuza bölündüğünde de benzer bir model görünür.",
        visualPhase: "s1-div129-19",
        pauseAfterSec: 7.8,
      },
      {
        kind: "narrator",
        text: "Müddessir Suresi'nde bu sayı Sekar olarak tanıtılır. 19 sayısıyla olan matematiksel bağlantısı sebebiyle ona ayrıca on dokuz da denilmiştir. \"Sekarın ne olduğunu bilir misin.\" \"Üzerinde ondokuz vardır.\" Müddessir 27 ve otuz.",
        visualPhase: "s1-name-19",
        pauseAfterSec: 1.4,
      },
      {
        kind: "narrator",
        text: "Sayıya Kur'an'da verilen isimleri de gördükten sonra asıl konumuza dönelim. Bu işlemdeki yüz on dördün Kur'an'ın sure sayısı olduğunu biliyoruz. Peki bu 360 nereden geldi?",
        visualPhase: "s1-trans-q1",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Bu 360 bizim seçtiğimiz bir sayı mı, modern matematikten ödünç alınmış bir sayı mı, yoksa modern matematiğin vahiy kitaplarından çaldığı bir sayı mı?",
        visualPhase: "s1-trans-q2",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Şimdi doğal matematiksel ilkelere bağlı kalarak Kur'an-ı Kerim üzerinde bu üçyüzatmış sayısına nasıl ulaştığımızı ve bu sayının ve Sekar'ın Kur'an'ı altı bin iki yüz otuz altı ayet olarak nasıl mühürlediğini görelim.",
        visualPhase: "s1-trans-final",
        pauseAfterSec: 1.5,
      },
    ],
  },

  // =========================================================================
  // SAHNE 02: CETVEL ANALOJİSİ (30 CM / 300 MM -> 360 / 114 / 6236 ÇEMBER BİRİMLERİ)
  // =========================================================================
  {
    id: "scene-2",
    index: 2,
    partLabel: "BÖLÜM 01 · AÇILIŞ & ÖLÇEK SİSTEMİ",
    title: "Cetvel Analojisi ve Çoklu Birim Sistemi",
    kicker: "Sahne 02 · Çoklu Birim Ölçeği",
    visualPreset: "ruler-to-circle-units",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration:
      "Yapacağımız şey temelde çok basit. Kur'an'ın tüm sure ve ayetlerini bir çemberin hem çevresine hem de çapına yerleştirerek basit sayımlar ve ölçümler yapacağız. Ancak bu işleme geçmeden önce çember geometrisi hakkında kısaca konuşalım. Matematiksel bir çember, birbiriyle orantılı birden çok birimle aynı anda ifade edilebilir.\nÖrneğin 114 birimle ifade ettiğimiz bu  çemberi, aynı zamanda 360 birimle de ifade edebiliriz.\nVe yine aynı çemberi altı bin iki yüz otuz altı alt birimle de ifade edebiliriz.\nBu birimler ve alt birimleri, aynı hat üzerinde belirli oranlarla birbirine bağlı ölçeklerdir.\nTıpkı bir metrenin metre, santimetre, milimetre gibi birbirine ölçekli alt birimlerden oluşması gibi.\nYani bu durum matematik açısından son derece tutarlı, hatta gereklidir.",
    subtitleText:
      "Tek çember üzerinde 114, 360 ve 6236 birimleri aynı hat üzerinde birbirine bağlı ölçeklerdir; tıpkı bir metrenin metre, santimetre ve milimetreden oluşması gibi.",
    defaultDurationSec: 70.3,
    highlightMetric: "1 m / 100 cm / 1000 mm → 114 / 360 / 6236",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Yapacağımız şey temelde çok basit. Kur'an'ın tüm sure ve ayetlerini bir çemberin hem çevresine hem de çapına yerleştirerek basit sayımlar ve ölçümler yapacağız. Ancak bu işleme geçmeden önce çember geometrisi hakkında kısaca konuşalım. Matematiksel bir çember, birbiriyle orantılı birden çok birimle aynı anda ifade edilebilir.",
        visualPhase: "s2-circle-intro",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "Örneğin 114 birimle ifade ettiğimiz bu  çemberi, aynı zamanda 360 birimle de ifade edebiliriz.",
        visualPhase: "s2-div-114-360",
        pauseAfterSec: 0.85,
      },
      {
        kind: "narrator",
        text: "Ve yine aynı çemberi altı bin iki yüz otuz altı alt birimle de ifade edebiliriz.",
        visualPhase: "s2-div-6236",
        pauseAfterSec: 0.85,
      },
      {
        kind: "narrator",
        text: "Bu birimler ve alt birimleri, aynı hat üzerinde belirli oranlarla birbirine bağlı ölçeklerdir.",
        visualPhase: "s2-units-summary",
        pauseAfterSec: 0.75,
      },
      {
        kind: "narrator",
        text: "Tıpkı bir metrenin metre, santimetre, milimetre gibi birbirine ölçekli alt birimlerden oluşması gibi.",
        visualPhase: "s2-ruler-analogy",
        pauseAfterSec: 1.15,
      },
      {
        kind: "narrator",
        text: "Yani bu durum matematik açısından son derece tutarlı, hatta gereklidir.",
        visualPhase: "s2-consistent-circle",
        pauseAfterSec: 1.8,
      },
    ],
  },

  // =========================================================================
  // SAHNE 03: ÇEVRE VE ÇAP ARASINDAKİ SABİT DOĞRU ORANTI & EKSEN BÖLÜNÜMLERİ
  // =========================================================================
  {
    id: "scene-3",
    index: 3,
    partLabel: "BÖLÜM 01 · AÇILIŞ & ÖLÇEK SİSTEMİ",
    title: "Çevre ve Çap Doğru Orantısı",
    kicker: "Sahne 03 · Doğru Orantı",
    visualPreset: "circle-proportion-scale",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration:
      "Ve her çember, çevresiyle doğru orantılı bir çapa , yani eksene sahiptir. Yani çevre ne kadar büyürse, çap da aynı oranda büyür. Çemberin çevre uzunluğu ile eksen uzunluğu arasında tutarlı ölçümler yapabilmek için çemberin çevresi kaç farklı birimle ifade ediliyorsa, ekseni de aynı birimlerle ifade edilmelidir. Bu sayede çevre ile çap arasında ölçekli de olsa ölçümler yapabiliriz.\nÇevre ve çap aynı birimlerle ifade edildiği için, bu değerleri tek bir gösterimde birleştirebiliriz.\nBu birimlerin isimlerini değiştirmek, matematiği hiç bir şekilde etkilemez. Bu nedenle birine sure, diğerine derece, diğerine de ayet diyerek ölçümlerimize devam edelim.",
    subtitleText:
      "Her çemberin çevresiyle doğru orantılı bir ekseni vardır; aynı birimler tek gösterimde birleştirilir ve ölçümlerimize sure, derece ve ayet isimleriyle devam edilir.",
    defaultDurationSec: 56.9,
    highlightMetric: "Çevre ∝ Çap · 114 sure / 360 derece / 6236 ayet",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Ve her çember, çevresiyle doğru orantılı bir çapa , yani eksene sahiptir. Yani çevre ne kadar büyürse, çap da aynı oranda büyür. Çemberin çevre uzunluğu ile eksen uzunluğu arasında tutarlı ölçümler yapabilmek için çemberin çevresi kaç farklı birimle ifade ediliyorsa, ekseni de aynı birimlerle ifade edilmelidir. Bu sayede çevre ile çap arasında ölçekli de olsa ölçümler yapabiliriz.",
        customLabel: "Çevre ve Çap Doğru Orantısı",
        visualPhase: "s3-proportion-scale",
        pauseAfterSec: 1.5,
      },
      {
        kind: "narrator",
        text: "Çevre ve çap aynı birimlerle ifade edildiği için, bu değerleri tek bir gösterimde birleştirebiliriz.",
        customLabel: "Birimleri Birleştirme",
        visualPhase: "s3-unit-merge",
        pauseAfterSec: 0.75,
      },
      {
        kind: "narrator",
        text: "Bu birimlerin isimlerini değiştirmek, matematiği hiç bir şekilde etkilemez. Bu nedenle birine sure, diğerine derece, diğerine de ayet diyerek ölçümlerimize devam edelim.",
        customLabel: "Sure, Derece ve Ayet İsimleri",
        visualPhase: "s3-unit-names",
        pauseAfterSec: 1.2,
      },
    ],
  },

  // =========================================================================
  // SAHNE 04: NÜZUL SIRASI VE ÇEMBER YERLEŞİMİ (2938 · 3118 · 3298)
  // =========================================================================
  {
    id: "scene-4",
    index: 4,
    partLabel: "BÖLÜM 02 · NÜZUL & 360 MERKEZ ÇEMBERİ",
    title: "Nüzul Sırası ve Çember Yerleşimi",
    kicker: "Sahne 04 · 2938 · 3118 · 3298",
    visualPreset: "nuzul-to-circle-merged",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `Şimdi Kur'an ayetlerini, nüzul sırasına, yani indiriliş tertibine göre görselleştirelim. Altıbinikiyüzotuzaltının tam orta noktası, üç bin yüzonsekiz olur.
Yüz on dört sureyi elliyedişer surelik iki eşit parçaya ayırdığımızda, ilk elli yedi surede 2938, ikinci elli yedi surede ise 3298 ayet bulunduğunu görürüz.
İki sayının da iki, üç, sekiz ve dokuz şeklinde aynı rakamlardan oluştuğuna, ve iki sayının da merkez noktası olan üçbinyüzonsekize yüzseksenbirim olacak şekilde eşit uzaklıkta bulunduğuna dikkat edin.
Şimdi bu nüzul dağılımını çemberimizin çevresine ve çapına, matematiksel ilkelere bağlı kalarak yerleştirelim.
Çemberimiz 6236 alt birimden oluştuğu için yarısı yani tam orta noktası da üçbinyüzonsekizdir.
Sıfırdan itibaren saymaya başladığımızda, ikibindokuzyüzotuzsekiz burada,
üçbinikiyüzdoksansekiz de burada olur.
Her iki noktanın merkez noktasına olan uzaklığı da 180 birimdir, onları da çember üzerine taşıyalım.
Çevre ile çapın birbiriyle orantılı aynı birimlere sahip olduğunu az önce görmüştük.
O halde çevre üzerindeki bu ölçüleri çap üzerine de soldan sağa doğru yerleştirelim.
Şimdi çevreye tekrar bakalım. Bir Merkez noktası ve 180 birimlik iki yay! Burada bize, 360 birimlik bir çember matematiğinin tarif edildiğini fark etmişsinizdir.
2938 ve 3298 arasındaki tüm birimleri, sayılarının her ikisini de hesaba katarak saydığımızda, arada toplam 361 birim olduğunu görürüz. Ve 361, ondokuzun karesidir.  Şimdi devam edelim.
Çevre üzerindeki bu ölçüler çap üzerinde de bulunduğuna göre, bu yayları, çevrenin ölçekli bir modeli olan çap üzerine taşıyıp, yayların ucunu biraz daha bükelim bakalım neler oluyor. Bu taşıma ve bükme işini, Necm Suresi'nde Muhammed aleyhisselama söylendiği gibi yapalım.`,
    subtitleText:
      "Nüzul sırasına göre 3118 orta noktasından 180'er birim ayrılan 2938 ve 3298 değerleri önce çember çevresine, ardından eksen karşılıklarına yerleştirilir.",
    defaultDurationSec: 161.8,
    highlightMetric: "2938 ↔ 3118 ↔ 3298",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Şimdi Kur'an ayetlerini, nüzul sırasına, yani indiriliş tertibine göre görselleştirelim. Altıbinikiyüzotuzaltının tam orta noktası, üç bin yüzonsekiz olur.",
        visualPhase: "s4-single-bar",
        pauseAfterSec: 0.55,
      },
      {
        kind: "narrator",
        text: "Yüz on dört sureyi elliyedişer surelik iki eşit parçaya ayırdığımızda, ilk elli yedi surede 2938, ikinci elli yedi surede ise 3298 ayet bulunduğunu görürüz.",
        visualPhase: "s4-bar-split-halves",
        pauseAfterSec: 0.55,
      },
      {
        kind: "narrator",
        text: "İki sayının da iki, üç, sekiz ve dokuz şeklinde aynı rakamlardan oluştuğuna, ve iki sayının da merkez noktası olan üçbinyüzonsekize yüzseksenbirim olacak şekilde eşit uzaklıkta bulunduğuna dikkat edin.",
        visualPhase: "s4-mark-180-equal",
        pauseAfterSec: 0.75,
      },
      {
        kind: "narrator",
        text: "Şimdi bu nüzul dağılımını çemberimizin çevresine ve çapına, matematiksel ilkelere bağlı kalarak yerleştirelim.",
        visualPhase: "s4-circle-intro",
        pauseAfterSec: 0.55,
      },
      {
        kind: "narrator",
        text: "Çemberimiz 6236 alt birimden oluştuğu için yarısı yani tam orta noktası da üçbinyüzonsekizdir.",
        visualPhase: "s4-circle-3118-lift",
        pauseAfterSec: 0.3,
      },
      {
        kind: "narrator",
        text: "Sıfırdan itibaren saymaya başladığımızda, ikibindokuzyüzotuzsekiz burada, ",
        customLabel: "2938 Noktasının Yerleşimi",
        visualPhase: "s4-circle-3118-land",
        pauseAfterSec: 0.45,
      },
      {
        kind: "narrator",
        text: "üçbinikiyüzdoksansekiz de burada olur.",
        customLabel: "3298 Noktasının Yerleşimi",
        visualPhase: "s4-circle-3118-land-ek-1",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Her iki noktanın merkez noktasına olan uzaklığı da 180 birimdir, onları da çember üzerine taşıyalım.",
        customLabel: "180 Birim Yayların Yerleşimi",
        visualPhase: "s4-circle-6236",
        pauseAfterSec: 0.35,
      },
      {
        kind: "narrator",
        text: "Çevre ile çapın birbiriyle orantılı aynı birimlere sahip olduğunu az önce görmüştük.\nO halde çevre üzerindeki bu ölçüleri çap üzerine de soldan sağa doğru yerleştirelim.",
        customLabel: "Ölçülerin Çap Üzerine Alınması",
        visualPhase: "s4-circle-6236-ek-1",
        pauseAfterSec: 0.75,
      },
      {
        kind: "narrator",
        text: "Şimdi çevreye tekrar bakalım. Bir Merkez noktası ve 180 birimlik iki yay! Burada bize, 360 birimlik bir çember matematiğinin tarif edildiğini fark etmişsinizdir.",
        customLabel: "Çevre 360 Matematik Vurgusu",
        visualPhase: "s4-axis-focus",
        pauseAfterSec: 0.55,
      },
      {
        kind: "narrator",
        text: "2938 ve 3298 arasındaki tüm birimleri, sayılarının her ikisini de hesaba katarak saydığımızda, arada toplam 361 birim olduğunu görürüz. Ve 361, ondokuzun karesidir.  Şimdi devam edelim.",
        customLabel: "Çevre 360 Matematik Vurgusu · Ek 1",
        visualPhase: "s4-axis-focus-ek-1",
      },
      {
        kind: "narrator",
        text: "Çevre üzerindeki bu ölçüler çap üzerinde de bulunduğuna göre, bu yayları, çevrenin ölçekli bir modeli olan çap üzerine taşıyıp, yayların ucunu biraz daha bükelim bakalım neler oluyor. Bu taşıma ve bükme işini, Necm Suresi'nde Muhammed aleyhisselama söylendiği gibi yapalım.",
        customLabel: "Yayların Çapa Taşınması ve Bükülmesi",
        visualPhase: "s4-axis-slide",
        pauseAfterSec: 1.4,
      },
    ],
  },

  // =========================================================================
  // SAHNE 05: ÇAP KARŞILIKLARI VE MERKEZDE 360 İÇ ÇEMBERİ (NECM 7-12)
  // =========================================================================
  {
    id: "scene-5",
    index: 5,
    partLabel: "BÖLÜM 02 · NÜZUL & 360 MERKEZ ÇEMBERİ",
    title: "Çap Karşılıkları ve Merkezde 360 İç Çemberi",
    kicker: "Sahne 05 · İki Yay Kadar",
    visualPreset: "inner-circle-360-necm",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration:
      "O en yüksek ufuktaydı. \"Derken yaklaştı.\" \"sonra sarktı.\" \"İki yay kadar\", \"hatta daha da yakın.\" \"Böylece kuluna vahyedeceğini vahyetti.\" \"Gözünün gördüğünü gönlü yalanlamadı.\" \"Gördüğü konusunda yine de onunla tartışacak mısınız.\" \"Göz kaymadı ve sınırı aşmadı.\" \"Andolsun Rabbinin en büyük ayetlerinden birini gördü.\" Necm Suresi'nin ilk 18 ayetinde bu geometrinin Muhammed aleyhisselama gökyüzünde gösterildiği anlatılır ve Sekar da 18 basamaktır. Ve on sekizinci ayetteki ifadeye dikkat edin. 'Rabbinin en büyük ayetlerinden biri.' Bu 'en büyük ayetler' ifadesi Kur'an'da Musa aleyhisselamın Firavun'a gösterdiği şeyler için de kullanılır. Yani bu geometri ve arkasındaki matematik Musa aleyhisselama da gösterildi. Bu konuya ilerde değinmek üzere şimdi asıl konumuza devam edelim. Yani çevre üzerindeki iki bin dokuz yüz otuz sekiz ve üç bin iki yüz doksan sekiz yaylarının kopyalarını eksen üzerindeki aynı noktalara taşıyıp bu yayları tıpkı Necm Suresi'nde ifade edildiği gibi iki yay kadar hatta daha yakın olacak şekilde büktüğümüzde, tam merkezde 360 birimlik kusursuz bir çember olduğunu görürüz.",
    subtitleText:
      "Necm Suresi'nin ilk 18 ayetinde bu geometrinin gökyüzünde gösterildiği anlatılır ve Sekar da 18 basamaktır; 2938 ve 3298 yaylarının kopyaları eksen üzerinde iki yay kadar bükülüp birleşerek merkezde 360 birimlik kusursuz iç çemberi kurar.",
    defaultDurationSec: 114.8,
    highlightMetric: "Necm 7-18 · 180 + 180 = 360",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "O en yüksek ufuktaydı.",
        visualPhase: "necm-7",
        pauseBeforeSec: 1.8,
        pauseAfterSec: 1.4,
      },
      {
        kind: "narrator",
        text: "\"Derken yaklaştı.\"",
        visualPhase: "necm-8-approach",
        pauseAfterSec: 1.5,
      },
      {
        kind: "narrator",
        text: "\"sonra sarktı.\"",
        visualPhase: "necm-8-hang",
        pauseAfterSec: 1.4,
      },
      {
        kind: "narrator",
        text: "\"İki yay kadar\",",
        visualPhase: "necm-two-bows",
        pauseAfterSec: 0.9,
      },
      {
        kind: "narrator",
        text: "\"hatta daha da yakın.\"",
        visualPhase: "necm-closer",
        pauseAfterSec: 2.2,
      },
      {
        kind: "narrator",
        text: "\"Böylece kuluna vahyedeceğini vahyetti.\"",
        visualPhase: "necm-10",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "\"Gözünün gördüğünü gönlü yalanlamadı.\"",
        visualPhase: "necm-11",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "\"Gördüğü konusunda yine de onunla tartışacak mısınız.\"",
        visualPhase: "necm-12",
        pauseAfterSec: 3.6,
      },
      {
        kind: "narrator",
        text: "\"Göz kaymadı ve sınırı aşmadı.\"",
        visualPhase: "necm-17",
        pauseAfterSec: 1.5,
      },
      {
        kind: "narrator",
        text: "\"Andolsun Rabbinin en büyük ayetlerinden birini gördü.\"",
        visualPhase: "necm-18",
        pauseAfterSec: 1.4,
      },
      {
        kind: "narrator",
        text: "Necm Suresi'nin ilk 18 ayetinde bu geometrinin Muhammed aleyhisselama gökyüzünde gösterildiği anlatılır ve Sekar da 18 basamaktır.",
        visualPhase: "necm-sekar-18",
        pauseAfterSec: 1.1,
      },
      {
        kind: "narrator",
        text: "Ve on sekizinci ayetteki ifadeye dikkat edin. 'Rabbinin en büyük ayetlerinden biri.'",
        visualPhase: "necm-phrase-18",
        pauseAfterSec: 1.0,
      },
      {
        kind: "narrator",
        text: "Bu 'en büyük ayetler' ifadesi Kur'an'da Musa aleyhisselamın Firavun'a gösterdiği şeyler için de kullanılır. Yani bu geometri ve arkasındaki matematik Musa aleyhisselama da gösterildi. Bu konuya ilerde değinmek üzere şimdi asıl konumuza devam edelim.",
        visualPhase: "necm-musa",
        pauseAfterSec: 1.4,
      },
      {
        kind: "narrator",
        text: "Yani çevre üzerindeki iki bin dokuz yüz otuz sekiz ve üç bin iki yüz doksan sekiz yaylarının kopyalarını eksen üzerindeki aynı noktalara taşıyıp bu yayları tıpkı Necm Suresi'nde ifade edildiği gibi iki yay kadar hatta daha yakın olacak şekilde büktüğümüzde, tam merkezde 360 birimlik kusursuz bir çember olduğunu görürüz.",
        visualPhase: "necm-inner-360",
        pauseAfterSec: 2.8,
      },
    ],
  },

  // =========================================================================
  // SAHNE 06: MERKEZDEN DIŞ ÇEMBERE 360 IŞIN İSPATI
  // =========================================================================
  {
    id: "scene-6",
    index: 6,
    partLabel: "BÖLÜM 03 · 360 IŞIN İSPATI & FİNAL",
    title: "Merkezden Dış Çembere 360 Işın İspatı",
    kicker: "Sahne 06 · 360 Işın İspatı",
    visualPreset: "inner-to-outer-360-rays",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration:
      "Görüleceği üzere nüzul sırasına göre dizilmiş Kur'an ayetlerinin matematiği, bize merkezde üç yüz altmış birimlik bir çember olduğunu gösteriyor. Merkezdeki 360 birimlik bu çember, aslında bütün çemberlerin 360 birim olarak ifade edilebileceğini bize söyler. Yani çemberin iç açılarının neden 360 olduğunu artık öğrendiniz.",
    subtitleText:
      "Nüzul sırasının merkezinde beliren 360 birimlik çember, bütün çemberlerin 360 birim olarak ifade edilebileceğini ve iç açıların neden 360° olduğunu gösterir.",
    defaultDurationSec: 29.9,
    highlightMetric: "Merkez Çember = 360 Birim · 360°",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Görüleceği üzere nüzul sırasına göre dizilmiş Kur'an ayetlerinin matematiği, bize merkezde üç yüz altmış birimlik bir çember olduğunu gösteriyor. Merkezdeki 360 birimlik bu çember, aslında bütün çemberlerin 360 birim olarak ifade edilebileceğini bize söyler.\nYani çemberin iç açılarının neden 360 olduğunu artık öğrendiniz.",
        visualPhase: "s6-inner-model",
        pauseAfterSec: 1.0,
      },
    ],
  },

  // =========================================================================
  // SAHNE 07: FİNAL (360 ÷ 114 = 315789473684210526 SEKAR SABİTİ & ÂLÂ 18-19)
  // =========================================================================
  {
    id: "scene-7",
    index: 7,
    partLabel: "BÖLÜM 03 · 360 IŞIN İSPATI & SEKAR",
    title: "360 / 114 = Sekar Sabiti ve Âlâ 18-19",
    kicker: "Sahne 07 · Sekar Sabiti",
    visualPreset: "final-sekar-360-div-114",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `Merkezdeki çember 360 birim ile ifade ediliyorsa, matematiksel tutarlılığı korumak için çevredeki çemberin de 360 birim ile ifade edilmesi gerekir. Biz bunu en başta yapmıştık.
Daha önce çevre ile çap arasındaki uyumu sağlamak için çap üzerinde belirlediğimiz 114 birim, yani 114 sure de halen yerinde duruyor.
Ve geriye, çemberin çevresindeki üç yüz altmışı, çapındaki yüz on dörde bölmek kalıyor.
Ve işte başlangıcı otuz bir, bitişi yirmi altı olan ve Müddessir otuz bir ve Bakara yirmi altı ayetlerinde Allah'ın vermek istediği örnek. Yani SEKAR. Diğer adıyla on dokuz.
otuzbir, elliyedi, seksendokuz, kırkyedi, otuzaltı, seksendört, yirmibir, sıfırbeş ve yirmi altı.
Ve tekrarlayan sonraki basamaklar.
Yani Kur'an sadece altıbinikiyüzotuzaltı ayet olarak değil, ilk elliyedi surede ikibindokuzyüzotuzsekiz, ikinci elliyedi surede üçbinikiyüzdoksansekiz ayet olacak şekilde de mühürlenmiş. Eğer Kur'an'da artı eksi 1 ayet farkı olsaydı, veya nüzul tertibindeki sayılardan biri biraz farklı olsaydı, bu matematik asla ortaya çıkamazdı.
Ve işte size bu geometrinin önceki kitaplarda da bulunduğuna işaret eden ve kendisi de toplam on dokuz ayetten oluşan Âlâ Suresi'nin son iki, yani onsekiz ve ondokuzuncu ayetleri: Bunlar, önceki sayfalarda da vardır. İbrahim ve Musa'nın sayfalarında. "Sekarın son basamağı onsekiz ve tekrarlamaya başladığı basamak, ondokuz". Bunlar önceki sayfalarda da vardır diyor Rahman. Başka ne desin!`,
    subtitleText:
      "360 / 114 = 315789473684210526... — 6236 ayet mührü ve Âlâ Suresi 18-19. ayetlerle Sekar sabitinin devirli yapısı.",
    defaultDurationSec: 128.4,
    highlightMetric: "360 / 114 = 315789473684210526",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Merkezdeki çember 360 birim ile ifade ediliyorsa, matematiksel tutarlılığı korumak için çevredeki çemberin de 360 birim ile ifade edilmesi gerekir. Biz bunu en başta yapmıştık.",
        visualPhase: "s7-intro-rays-pre",
        pauseAfterSec: 0.15,
      },
      {
        kind: "narrator",
        text: "Daha önce çevre ile çap arasındaki uyumu sağlamak için çap üzerinde belirlediğimiz 114 birim, yani 114 sure de halen yerinde duruyor.",
        visualPhase: "s7-intro-114",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Ve geriye, çemberin çevresindeki üç yüz altmışı, çapındaki yüz on dörde bölmek kalıyor.",
        visualPhase: "s7-ratio-setup",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Ve işte başlangıcı otuz bir, bitişi yirmi altı olan ve Müddessir otuz bir ve Bakara yirmi altı ayetlerinde Allah'ın vermek istediği örnek. Yani SEKAR. Diğer adıyla on dokuz.",
        visualPhase: "s7-seal-31-26",
        pauseAfterSec: 0.7,
      },
      {
        kind: "narrator",
        text: "otuzbir, elliyedi, seksendokuz, kırkyedi, otuzaltı, seksendört, yirmibir, sıfırbeş ve yirmi altı.",
        visualPhase: "s7-sekar-digits",
        pauseAfterSec: 1.5,
        compactInternalPauses: true,
      },
      {
        kind: "narrator",
        text: "Ve tekrarlayan sonraki basamaklar.",
        customLabel: "Devirli Tekrarlayan Basamaklar",
        visualPhase: "s7-sekar-digits-ek-1",
        pauseAfterSec: 2.2,
      },
      {
        kind: "narrator",
        text: "Yani Kur'an sadece altıbinikiyüzotuzaltı ayet olarak değil, ilk elliyedi surede ikibindokuzyüzotuzsekiz, ikinci elliyedi surede üçbinikiyüzdoksansekiz ayet olacak şekilde de mühürlenmiş. Eğer Kur'an'da artı eksi 1 ayet farkı olsaydı, veya nüzul tertibindeki sayılardan biri biraz farklı olsaydı, bu matematik asla ortaya çıkamazdı.",
        visualPhase: "s7-seal-2938-3298",
        pauseAfterSec: 1.5,
      },
      {
        kind: "narrator",
        text: "Ve işte size bu geometrinin önceki kitaplarda da bulunduğuna işaret eden ve kendisi de toplam on dokuz ayetten oluşan Âlâ Suresi'nin son iki, yani onsekiz ve ondokuzuncu ayetleri: Bunlar, önceki sayfalarda da vardır. İbrahim ve Musa'nın sayfalarında. \"Sekarın son basamağı onsekiz ve tekrarlamaya başladığı basamak, ondokuz\". Bunlar önceki sayfalarda da vardır diyor Rahman. Başka ne desin!",
        customLabel: "Âlâ 18-19 ve Önceki Sayfalar",
        visualPhase: "s7-ala-18-19",
        pauseAfterSec: 1.5,
      },
    ],
  },

  // =========================================================================
  // SAHNE 08: TASDİK MEKANİZMASI (FATIR 31 VE BAKARA 26)
  // =========================================================================
  {
    id: "scene-8",
    index: 8,
    partLabel: "BÖLÜM 04 · TASDİK AYETLERİ & BAKARA 26",
    title: "Tasdik Mekanizması: Fatır 31 ve Bakara 26",
    kicker: "Sahne 08 · Fatır 31 & Bakara 26",
    visualPreset: "sekar-top-tasdik-bakara",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `Ve bu sayının sadece Kur'an'da değil, önceki kitaplarda da bulunduğunu ve matematiksel bir tasdik mekanizması olduğunu anlatan otuzbir numaralı bir başka ayet. "Kendinden öncekileri tasdik edici olarak sana kitaptan vahyettiğimiz, gerçeğin ta kendisidir. Şüphesiz Allah, haber alandır, görendir". Fatır otuz bir.
Şimdi "Allah bu örnekle ne demek istedi" sözünün geçtiği iki ayetten biri olan Bakara Suresi'nin yirmi altıncı ayetine biraz daha yakından bakalım:
Ayetin tamamı şöyle:
Şüphesiz Allah bir sivrisineği de, ondan daha üstün olanı da örnek vermekten çekinmez. Böylece inananlar, kuşkusuz bunun Rablerinden gelen bir gerçek olduğunu bilirler.
İnkârcılar ise, 'Allah bu örnekle ne demek istedi' derler. Oysa Allah bununla birçoğunu saptırır, birçoğunu da hidayete erdirir. Ancak O, fasıklardan başkasını saptırmaz. Bakara yirmi altı.`,
    subtitleText:
      "Fatır 31 önceki kitapları tasdik eden bu gerçeği bildirirken, Bakara 26 'Allah bu örnekle ne demek istedi' sorusunun bağlamını ortaya koyar.",
    defaultDurationSec: 72.5,
    highlightMetric: "Fatır 31 · Bakara 26",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Ve bu sayının sadece Kur'an'da değil, önceki kitaplarda da bulunduğunu ve matematiksel bir tasdik mekanizması olduğunu anlatan otuzbir numaralı bir başka ayet. \"Kendinden öncekileri tasdik edici olarak sana kitaptan vahyettiğimiz, gerçeğin ta kendisidir. Şüphesiz Allah, haber alandır, görendir\". Fatır otuz bir.",
        customLabel: "Fatır 31 Tasdik Ayeti",
        visualPhase: "s8-fatir-31",
        pauseAfterSec: 2.0,
      },
      {
        kind: "narrator",
        text: "Şimdi \"Allah bu örnekle ne demek istedi\" sözünün geçtiği iki ayetten biri olan Bakara Suresi'nin yirmi altıncı ayetine biraz daha yakından bakalım:\nAyetin tamamı şöyle:",
        customLabel: "Bakara 26'ya Yakın Bakış",
        visualPhase: "s8-bakara-26-intro",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "Şüphesiz Allah bir sivrisineği de, ondan daha üstün olanı da örnek vermekten çekinmez. Böylece inananlar, kuşkusuz bunun Rablerinden gelen bir gerçek olduğunu bilirler.\nİnkârcılar ise, 'Allah bu örnekle ne demek istedi' derler. Oysa Allah bununla birçoğunu saptırır, birçoğunu da hidayete erdirir. Ancak O, fasıklardan başkasını saptırmaz. Bakara yirmi altı.",
        customLabel: "Bakara 26 Tam Ayet Metni",
        visualPhase: "s8-bakara-26-verse",
        pauseAfterSec: 1.2,
      },
    ],
  },

  // =========================================================================
  // SAHNE 09: FEVKAHA KAVRAMI VE BASAMAK DEĞERİ (31 ≫ 26)
  // =========================================================================
  {
    id: "scene-9",
    index: 9,
    partLabel: "BÖLÜM 04 · TASDİK AYETLERİ & BAKARA 26",
    title: "Fevkaha ve Basamak Değeri: 31 ve 26",
    kicker: "Sahne 09 · Fevkaha & Basamak Değeri",
    visualPreset: "sekar-top-fevkaha-value",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `26 numaralı bu ayette çok küçük bir şeyin örnek verildiği ve bundan daha üstün olan başka bir şeyin de varlığından söz edildiğine dikkat edin.
Burada kullanılan "fevkahaa" kelimesidir. Fevkahaa, ondan daha büyük, ondan daha üstün gibi anlamlara gelir, Türkçeye dahi geçmiştir. En iyisini, en üstününü ifade etmek için Fevkalâde deriz mesela.
Ve Sekar'ı incelediğimizde otuz bir sayısının konumunun, yirmi altı sayısının konumundan trilyonlarca kat daha büyük bir basamak değerine sahip olduğunu görüyoruz.
Yani Allah'ın bu örnekle Sekar'ı ve onun ilk ve son basamaklarını kastettiğini anlıyoruz.`,
    subtitleText:
      "Bakara 26'daki 'fevkaha' vurgusu ve Sekar'ın ilk basamaklarındaki 31 ile son basamaklarındaki 26 arasındaki trilyonlarca kat basamak değeri farkı.",
    defaultDurationSec: 51.5,
    highlightMetric: "Fevkaha · 31 ≫ 26 Basamak Değeri",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "26 numaralı bu ayette çok küçük bir şeyin örnek verildiği ve bundan daha üstün olan başka bir şeyin de varlığından söz edildiğine dikkat edin.\nBurada kullanılan \"fevkahaa\" kelimesidir. Fevkahaa, ondan daha büyük, ondan daha üstün gibi anlamlara gelir, Türkçeye dahi geçmiştir. En iyisini, en üstününü ifade etmek için Fevkalâde deriz mesela.",
        customLabel: "Fevkaha Kelimesinin Anlamı",
        visualPhase: "s9-bakara-fevkaha",
        pauseAfterSec: 1.0,
      },
      {
        kind: "narrator",
        text: "Ve Sekar'ı incelediğimizde otuz bir sayısının konumunun, yirmi altı sayısının konumundan trilyonlarca kat daha büyük bir basamak değerine sahip olduğunu görüyoruz.\nYani Allah'ın bu örnekle Sekar'ı ve onun ilk ve son basamaklarını kastettiğini anlıyoruz.",
        customLabel: "Basamak Değeri: 31 ve 26",
        visualPhase: "s9-sekar-place-value",
        pauseAfterSec: 1.2,
      },
    ],
  },

  // =========================================================================
  // SAHNE 10: İNANANLARIN TASDİKİ, HİDAYET VE KAPANIŞ
  // =========================================================================
  {
    id: "scene-10",
    index: 10,
    partLabel: "BÖLÜM 05 · İMAN, HİDAYET VE KAPANIŞ",
    title: "İnananların Tasdiki, Hidayet ve Kapanış",
    kicker: "Sahne 10 · Tasdik, Hidayet & Kapanış",
    visualPreset: "sekar-top-belief-outro",
    stylePrompt: UNIFORM_STYLE_PROMPT,
    narration: `Peki Bakara yirmi altıda başka ne söyleniyor?
Böylece inananlar, kuşkusuz bunun Rablerinden gelen bir gerçek olduğunu bilirler.
Yani bu bilgiden önce kitabın Allah'dan olduğuna zaten inananlar, bunun Rablerinden gelen matematiksel bir kanıt olduğunu da anlarlar ve kalpleri yatışır, mutmain olurlar deniliyor.
Buna benzer ifadeler, yine Müddessir otuz birde de geçer. Orada da Sekar'ın ne işe yarayacağı hakkında bilgi verilirken, "kitap verilenler de kesin bir bilgiyle inansın, iman edenlerin de imanları artsın, kitap verilenler ve inananlar kuşkuya kapılmasın" ifadelerine yer verilir. Bakara 26 ile ne kadar benzer değil mi?
Müddessir otuzbirdeki kitap verilenler ifadesinden kast edilen, Yahudi ve Hristiyanlardır. Ayetin bu cümleleri, bu matematiğin, yani Sekar'ın, Yahudi ve Hristiyanların da Kur'an hakkındaki şüphelerini gidereceğini ifade ediyor.
Fatır otuz birdeki ifadeyi hatırlayın: "sana kitaptan vahyettiğimiz, gerçeğin ta kendisidir".
Ve yine Fatır Suresi'nin ondokuzuncu ayetini. "Görenle görmeyen bir değildir.
Fatır Suresi'nin otuzbirinci ayetinde bunun gerçek olduğu haber verilirken, aynı surenin ondokuzuncu ayetine bu gerçeği görenlerin ve göremeyenlerin olacağı ve bunların Allah katında bir olmayacağı da haber veriliyor.
Yine Bakara yirmi altıda "(Allah) bununla birçoğunu saptırır, birçoğunu da hidayet eder" denilirken, harfi harfine aynı olmasa da Müddessir otuz birde de benzer bir ifadeyle "Böylece Allah dilediğini saptırır, dilediğini hidayet eder" şeklinde benzer ifadeler kullanılır.
Yani bu Sekar ve onun matematiğinin bir takım insanların sapmasına, bir takım insanların da hidayetine vesile olma özelliğine sahip olduğu haber veriliyor.
İnkârcıların da zaten "Allah bu örnekle ne demek istedi" diyerek örneği anlamak istemeyeceklerini, küçümseyeceklerini haber veriyor.`,
    subtitleText:
      "Bakara 26, Müddessir 31, Fatır 31 ve Fatır 19 ayetlerinin inananlara kesin bilgi vermesi, hidayet ve saptırma vurgusu ile kapanış.",
    defaultDurationSec: 154.9,
    highlightMetric: "Bakara 26 · Müddessir 31 · Fatır 31 & 19 · SEKAR & 19",
    hideWatermark: true,
    segments: [
      {
        kind: "narrator",
        text: "Peki Bakara yirmi altıda başka ne söyleniyor?\nBöylece inananlar, kuşkusuz bunun Rablerinden gelen bir gerçek olduğunu bilirler.\nYani bu bilgiden önce kitabın Allah'dan olduğuna zaten inananlar, bunun Rablerinden gelen matematiksel bir kanıt olduğunu da anlarlar ve kalpleri yatışır, mutmain olurlar deniliyor.",
        customLabel: "İnananların Kesin Bilgisi (Bakara 26)",
        visualPhase: "s10-belief-bakara-26",
        pauseAfterSec: 0.65,
      },
      {
        kind: "narrator",
        text: "Buna benzer ifadeler, yine Müddessir otuz birde de geçer. Orada da Sekar'ın ne işe yarayacağı hakkında bilgi verilirken, \"kitap verilenler de kesin bir bilgiyle inansın, iman edenlerin de imanları artsın, kitap verilenler ve inananlar kuşkuya kapılmasın\" ifadelerine yer verilir. Bakara 26 ile ne kadar benzer değil mi?",
        customLabel: "Müddessir 31 ve Fatır 31 Tasdiki",
        visualPhase: "s10-belief-muddessir-fatir",
        pauseAfterSec: 0.9,
      },
      {
        kind: "narrator",
        text: "Müddessir otuzbirdeki kitap verilenler ifadesinden kast edilen, Yahudi ve Hristiyanlardır. Ayetin bu cümleleri, bu matematiğin, yani Sekar'ın, Yahudi ve Hristiyanların da Kur'an hakkındaki şüphelerini gidereceğini ifade ediyor. ",
        customLabel: "Müddessir 31 ve Fatır 31 Tasdiki · Ek 1",
        visualPhase: "s10-belief-muddessir-fatir-ek-1",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "Fatır otuz birdeki ifadeyi hatırlayın: \"sana kitaptan vahyettiğimiz, gerçeğin ta kendisidir\".\nVe yine Fatır Suresi'nin ondokuzuncu ayetini. \"Görenle görmeyen bir değildir.\nFatır Suresi'nin otuzbirinci ayetinde bunun gerçek olduğu haber verilirken, aynı surenin ondokuzuncu ayetine bu gerçeği görenlerin ve göremeyenlerin olacağı ve bunların Allah katında bir olmayacağı da haber veriliyor. ",
        customLabel: "Müddessir 31 ve Fatır 31 Tasdiki · Ek 2",
        visualPhase: "s10-belief-muddessir-fatir-ek-2",
        pauseAfterSec: 0.6,
      },
      {
        kind: "narrator",
        text: "Yine Bakara yirmi altıda \"(Allah) bununla birçoğunu saptırır, birçoğunu da hidayet eder\" denilirken, harfi harfine aynı olmasa da Müddessir otuz birde de benzer bir ifadeyle \"Böylece Allah dilediğini saptırır, dilediğini hidayet eder\" şeklinde benzer ifadeler kullanılır.\nYani bu Sekar ve onun matematiğinin bir takım insanların sapmasına, bir takım insanların da hidayetine vesile olma özelliğine sahip olduğu haber veriliyor.",
        customLabel: "Hidayet ve Saptırma Vurgusu",
        visualPhase: "s10-guidance-misguidance",
        pauseAfterSec: 0.9,
      },
      {
        kind: "narrator",
        text: "İnkârcıların da zaten \"Allah bu örnekle ne demek istedi\" diyerek örneği anlamak istemeyeceklerini, küçümseyeceklerini haber veriyor.",
        customLabel: "İnkârcıların Tutumu ve Kapanış",
        visualPhase: "s10-disbelievers-outro",
        pauseAfterSec: 2.8,
      },
    ],
  },
];