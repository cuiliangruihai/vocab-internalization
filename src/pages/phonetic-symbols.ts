export type PhoneticChartGroupId =
  | "shortVowels"
  | "longVowels"
  | "diphthongs"
  | "plosives"
  | "fricatives"
  | "affricates"
  | "nasals"
  | "approximants";

export type PhoneticChartGroup = {
  id: PhoneticChartGroupId;
  label: string;
  kind: "vowel" | "consonant";
};

export type PhoneticChartSymbol = {
  symbol: string;
  group: PhoneticChartGroupId;
  example: {
    word: string;
    ipa: string;
    spelling: string;
  };
  tip: string;
};

export const phoneticChartGroups: PhoneticChartGroup[] = [
  { id: "shortVowels", label: "单元音（短）", kind: "vowel" },
  { id: "longVowels", label: "单元音（长）", kind: "vowel" },
  { id: "diphthongs", label: "双元音", kind: "vowel" },
  { id: "plosives", label: "爆破音", kind: "consonant" },
  { id: "fricatives", label: "摩擦音", kind: "consonant" },
  { id: "affricates", label: "破擦音", kind: "consonant" },
  { id: "nasals", label: "鼻音", kind: "consonant" },
  { id: "approximants", label: "近音", kind: "consonant" },
];

export const phoneticChartSymbols: PhoneticChartSymbol[] = [
  { symbol: "/ɪ/", group: "shortVowels", example: { word: "sit", ipa: "/sɪt/", spelling: "i" }, tip: "短促的前元音，发音时嘴唇放松。" },
  { symbol: "/e/", group: "shortVowels", example: { word: "bed", ipa: "/bed/", spelling: "e" }, tip: "舌前部抬到中间位置，嘴巴微开。" },
  { symbol: "/æ/", group: "shortVowels", example: { word: "cat", ipa: "/kæt/", spelling: "a" }, tip: "舌位靠前，开口比 /e/ 大。" },
  { symbol: "/ʌ/", group: "shortVowels", example: { word: "cup", ipa: "/kʌp/", spelling: "u" }, tip: "嘴唇放松，舌头处在口腔中部。" },
  { symbol: "/ɒ/", group: "shortVowels", example: { word: "hot", ipa: "/hɒt/", spelling: "o" }, tip: "英式英语中的短后元音，嘴唇略圆。" },
  { symbol: "/ʊ/", group: "shortVowels", example: { word: "book", ipa: "/bʊk/", spelling: "oo" }, tip: "短促、放松的后元音，嘴唇略圆。" },
  { symbol: "/ə/", group: "shortVowels", example: { word: "about", ipa: "/əˈbaʊt/", spelling: "a" }, tip: "弱读音节常见的中央元音，轻而短。" },

  { symbol: "/iː/", group: "longVowels", example: { word: "see", ipa: "/siː/", spelling: "ee" }, tip: "舌前部抬高，嘴角稍向两边展开。" },
  { symbol: "/ɑː/", group: "longVowels", example: { word: "car", ipa: "/kɑː/", spelling: "ar" }, tip: "舌位靠后，口腔打开，发音延长。" },
  { symbol: "/ɔː/", group: "longVowels", example: { word: "door", ipa: "/dɔː/", spelling: "oor" }, tip: "舌位靠后，嘴唇收圆，发音延长。" },
  { symbol: "/uː/", group: "longVowels", example: { word: "blue", ipa: "/bluː/", spelling: "ue" }, tip: "舌后部抬高，嘴唇收圆，发音延长。" },
  { symbol: "/ɜː/", group: "longVowels", example: { word: "bird", ipa: "/bɜːd/", spelling: "ir" }, tip: "舌头放在口腔中部，声音持续一拍。" },

  { symbol: "/eɪ/", group: "diphthongs", example: { word: "day", ipa: "/deɪ/", spelling: "ay" }, tip: "舌位从中前部向高前部滑动。" },
  { symbol: "/aɪ/", group: "diphthongs", example: { word: "time", ipa: "/taɪm/", spelling: "i" }, tip: "从较开的位置滑向高前部。" },
  { symbol: "/ɔɪ/", group: "diphthongs", example: { word: "boy", ipa: "/bɔɪ/", spelling: "oy" }, tip: "从圆唇的后元音滑向前元音。" },
  { symbol: "/aʊ/", group: "diphthongs", example: { word: "now", ipa: "/naʊ/", spelling: "ow" }, tip: "从较开的元音滑向圆唇的后元音。" },
  { symbol: "/əʊ/", group: "diphthongs", example: { word: "go", ipa: "/ɡəʊ/", spelling: "o" }, tip: "舌位从中央向后部移动，嘴唇逐渐收圆。" },
  { symbol: "/ɪə/", group: "diphthongs", example: { word: "ear", ipa: "/ɪə/", spelling: "ear" }, tip: "从前元音滑向中央位置，现代口音读法有差异。" },
  { symbol: "/eə/", group: "diphthongs", example: { word: "hair", ipa: "/heə/", spelling: "air" }, tip: "从中前元音滑向中央位置，现代口音读法有差异。" },
  { symbol: "/ʊə/", group: "diphthongs", example: { word: "pure", ipa: "/pjʊə/", spelling: "ure" }, tip: "从圆唇后元音滑向中央位置，现代口音读法有差异。" },

  { symbol: "/p/", group: "plosives", example: { word: "pen", ipa: "/pen/", spelling: "p" }, tip: "双唇闭合后放开，声带不振动。" },
  { symbol: "/b/", group: "plosives", example: { word: "bat", ipa: "/bæt/", spelling: "b" }, tip: "双唇闭合后放开，声带振动。" },
  { symbol: "/t/", group: "plosives", example: { word: "top", ipa: "/tɒp/", spelling: "t" }, tip: "舌尖抵住齿龈后放开，声带不振动。" },
  { symbol: "/d/", group: "plosives", example: { word: "dog", ipa: "/dɒɡ/", spelling: "d" }, tip: "舌尖抵住齿龈后放开，声带振动。" },
  { symbol: "/k/", group: "plosives", example: { word: "cat", ipa: "/kæt/", spelling: "c" }, tip: "舌后部抵住软腭后放开，声带不振动。" },
  { symbol: "/ɡ/", group: "plosives", example: { word: "go", ipa: "/ɡəʊ/", spelling: "g" }, tip: "舌后部抵住软腭后放开，声带振动。" },

  { symbol: "/f/", group: "fricatives", example: { word: "fish", ipa: "/fɪʃ/", spelling: "f" }, tip: "上齿轻触下唇，让气流从缝隙摩擦而出。" },
  { symbol: "/v/", group: "fricatives", example: { word: "van", ipa: "/væn/", spelling: "v" }, tip: "口型与 /f/ 相近，发音时声带振动。" },
  { symbol: "/θ/", group: "fricatives", example: { word: "think", ipa: "/θɪŋk/", spelling: "th" }, tip: "舌尖轻放在上下齿之间，声带不振动。" },
  { symbol: "/ð/", group: "fricatives", example: { word: "this", ipa: "/ðɪs/", spelling: "th" }, tip: "口型与 /θ/ 相近，发音时声带振动。" },
  { symbol: "/s/", group: "fricatives", example: { word: "see", ipa: "/siː/", spelling: "s" }, tip: "舌尖接近齿龈，气流从齿缝摩擦而过。" },
  { symbol: "/z/", group: "fricatives", example: { word: "zoo", ipa: "/zuː/", spelling: "z" }, tip: "口型与 /s/ 相近，发音时声带振动。" },
  { symbol: "/ʃ/", group: "fricatives", example: { word: "ship", ipa: "/ʃɪp/", spelling: "sh" }, tip: "舌面靠近硬腭后部，嘴唇略向前收。" },
  { symbol: "/ʒ/", group: "fricatives", example: { word: "measure", ipa: "/ˈmeʒə/", spelling: "s" }, tip: "发音位置接近 /ʃ/，同时让声带振动。" },
  { symbol: "/h/", group: "fricatives", example: { word: "hat", ipa: "/hæt/", spelling: "h" }, tip: "气流从喉部轻轻呼出，口型随后的元音变化。" },

  { symbol: "/tʃ/", group: "affricates", example: { word: "chip", ipa: "/tʃɪp/", spelling: "ch" }, tip: "先阻住气流，再从窄缝摩擦放出，声带不振动。" },
  { symbol: "/dʒ/", group: "affricates", example: { word: "jam", ipa: "/dʒæm/", spelling: "j" }, tip: "口型与 /tʃ/ 接近，发音时声带振动。" },

  { symbol: "/m/", group: "nasals", example: { word: "map", ipa: "/mæp/", spelling: "m" }, tip: "双唇闭合，气流从鼻腔通过。" },
  { symbol: "/n/", group: "nasals", example: { word: "net", ipa: "/net/", spelling: "n" }, tip: "舌尖抵住齿龈，气流从鼻腔通过。" },
  { symbol: "/ŋ/", group: "nasals", example: { word: "sing", ipa: "/sɪŋ/", spelling: "ng" }, tip: "舌后部抬起抵住软腭，气流从鼻腔通过。" },

  { symbol: "/l/", group: "approximants", example: { word: "lip", ipa: "/lɪp/", spelling: "l" }, tip: "舌尖接触齿龈，气流从舌头两侧流出。" },
  { symbol: "/r/", group: "approximants", example: { word: "red", ipa: "/red/", spelling: "r" }, tip: "舌头靠近口腔顶部但不接触；这里采用传统 DJ 写法。" },
  { symbol: "/j/", group: "approximants", example: { word: "yes", ipa: "/jes/", spelling: "y" }, tip: "舌面靠近硬腭，快速滑向后面的元音。" },
  { symbol: "/w/", group: "approximants", example: { word: "wet", ipa: "/wet/", spelling: "w" }, tip: "双唇先收圆，再快速滑向后面的元音。" },
];

const phoneticChartAudioIds: Record<string, string> = {
  "/ɪ/": "ph_i",
  "/e/": "ph_e",
  "/æ/": "ph_ae",
  "/ʌ/": "ph_u",
  "/ɒ/": "ph_o",
  "/ʊ/": "ph_uu_short",
  "/ə/": "ph_ee",
  "/iː/": "ph_ii",
  "/ɑː/": "ph_ar",
  "/ɔː/": "ph_or",
  "/uː/": "ph_uu",
  "/ɜː/": "ph_er",
  "/eɪ/": "ph_ei",
  "/aɪ/": "ph_ai",
  "/ɔɪ/": "ph_oi",
  "/aʊ/": "ph_ow",
  "/əʊ/": "ph_ou",
  "/ɪə/": "ph_ear",
  "/eə/": "ph_air",
  "/ʊə/": "ph_ure",
  "/p/": "ph_p",
  "/b/": "ph_b",
  "/t/": "ph_t",
  "/d/": "ph_d",
  "/k/": "ph_k",
  "/ɡ/": "ph_g",
  "/f/": "ph_f",
  "/v/": "ph_v",
  "/θ/": "ph_th_unvoiced",
  "/ð/": "ph_th_voiced",
  "/s/": "ph_s",
  "/z/": "ph_z",
  "/ʃ/": "ph_sh",
  "/ʒ/": "ph_ri",
  "/h/": "ph_h",
  "/tʃ/": "ph_ch",
  "/dʒ/": "ph_j",
  "/m/": "ph_m",
  "/n/": "ph_n",
  "/ŋ/": "ph_ng",
  "/l/": "ph_l",
  "/r/": "ph_r",
  "/j/": "ph_y",
  "/w/": "ph_w",
};

export function getPhoneticChartAudioUrl(symbol: string) {
  const audioId = phoneticChartAudioIds[symbol];
  return audioId ? `/api/phonetic-audio/${audioId}.mp3` : undefined;
}
