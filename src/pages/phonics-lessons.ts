export type PhonicsExample = {
  word: string;
  ipa: string;
  parts: Array<{ spelling: string; sound: string }>;
  meaning: string;
};

export type PhonicsTutorial = {
  id: string;
  title: string;
  mode: "看字母拼读" | "听音拆分与拼写" | "读写结合";
  summary: string;
  explanation: string;
  targetSound: { ipa: string; word: string };
  examples: PhonicsExample[];
  blendDemo?: PhonicsExample;
  note?: string;
  canSkip?: boolean;
};

export type PhonicsStage = {
  id: string;
  displayCode: string;
  title: string;
  description: string;
  tutorials: PhonicsTutorial[];
};

function example(
  word: string,
  ipa: string,
  parts: Array<[spelling: string, sound: string]>,
  meaning: string,
): PhonicsExample {
  return { word, ipa, parts: parts.map(([spelling, sound]) => ({ spelling, sound })), meaning };
}

function tutorial(value: PhonicsTutorial) {
  return value;
}

export const phonicsStages: PhonicsStage[] = [
  {
    id: "preparation",
    displayCode: "起步",
    title: "先听见声音，再看拼写",
    description: "区分字母名称和字母音，练习把连续语流听成一个个音，再映射到拼写。",
    tutorials: [
      tutorial({
        id: "letter-name-and-sound",
        title: "字母名称不等于单词里的发音",
        mode: "读写结合",
        summary: "字母名称用来认字母；读词时要找它在当前拼写中的声音。",
        explanation: "字母 A 的名称是 /eɪ/，但它在 cat 里读 /æ/。先看字母组合，再判断它在这个词里表示什么音；不要把字母名称直接连成单词。",
        targetSound: { ipa: "/æ/", word: "cat" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["a", "/æ/"], ["t", "/t/"]], "a 在 cat 中表示 /æ/，不是字母名称 /eɪ/。"),
          example("name", "/neɪm/", [["n", "/n/"], ["a_e", "/eɪ/"], ["m", "/m/"]], "在常见的 a_e 模式中，a 表示 /eɪ/，末尾 e 不发音。"),
        ],
        canSkip: true,
      }),
      tutorial({
        id: "hear-segment-spell",
        title: "听音拆分，再对应拼写",
        mode: "听音拆分与拼写",
        summary: "拼写时从听到的声音出发，按顺序找字母或字母组合。",
        explanation: "先完整听一个词，再按顺序数清语音，最后为每个语音选择拼写。阅读的方向相反：从拼写找声音，再把声音连起来。一个音也可能需要两个字母来表示。",
        targetSound: { ipa: "/m/", word: "map" },
        examples: [
          example("sun", "/sʌn/", [["s", "/s/"], ["u", "/ʌ/"], ["n", "/n/"]], "听到三个音后，按顺序写成 s-u-n。"),
          example("fish", "/fɪʃ/", [["f", "/f/"], ["i", "/ɪ/"], ["sh", "/ʃ/"]], "fish 有三个音；最后的 /ʃ/ 由两个字母 sh 表示。"),
        ],
        blendDemo: example("hat", "/hæt/", [["h", "/h/"], ["a", "/æ/"], ["t", "/t/"]], "把 /h/、/æ/、/t/ 顺着连起来，读成一个完整的词。"),
        canSkip: true,
      }),
    ],
  },
  {
    id: "level-1",
    displayCode: "01+",
    title: "Level 1+ · 单字母与短元音",
    description: "从常见辅音和短元音开始，逐步拼读简单短词，并留意 c、k、ck 的常见位置。",
    tutorials: [
      tutorial({
        id: "short-vowels-cvc",
        title: "短 a：从 s、a、t、p 拼出短词",
        mode: "看字母拼读",
        summary: "先稳定读出 /æ/，再把它和前后辅音连起来。",
        explanation: "CVC 表示辅音—元音—辅音的拼写顺序。看到 sat 这类词时，先识别每个字母的常见音，再从左到右合读；不要在辅音之间加出额外元音。",
        targetSound: { ipa: "/æ/", word: "sat" },
        examples: [
          example("sat", "/sæt/", [["s", "/s/"], ["a", "/æ/"], ["t", "/t/"]], "三个字母各对应一个音。"),
          example("tap", "/tæp/", [["t", "/t/"], ["a", "/æ/"], ["p", "/p/"]], "换掉首尾辅音，短 a 的读法保持不变。"),
          example("pat", "/pæt/", [["p", "/p/"], ["a", "/æ/"], ["t", "/t/"]], "读完整词时把三个音平滑连接。"),
        ],
        blendDemo: example("sat", "/sæt/", [["s", "/s/"], ["a", "/æ/"], ["t", "/t/"]], "由慢到快连读 /s/—/æ/—/t/。"),
      }),
      tutorial({
        id: "short-i-cvc",
        title: "短 i：把 /ɪ/ 放进短词",
        mode: "看字母拼读",
        summary: "在常见短词中辨认短促、放松的 /ɪ/。",
        explanation: "短 i 常见于 sit、pin 这样的闭音节短词。先读清中间的元音，再把首尾辅音接上；/ɪ/ 和长元音 /iː/ 的舌位、时长都不同。",
        targetSound: { ipa: "/ɪ/", word: "sit" },
        examples: [
          example("sit", "/sɪt/", [["s", "/s/"], ["i", "/ɪ/"], ["t", "/t/"]], "中间的 i 发短 /ɪ/。"),
          example("pin", "/pɪn/", [["p", "/p/"], ["i", "/ɪ/"], ["n", "/n/"]], "先确认中间音，再连接两个辅音。"),
          example("dim", "/dɪm/", [["d", "/d/"], ["i", "/ɪ/"], ["m", "/m/"]], "同一元音拼写可以和不同辅音组合。"),
        ],
      }),
      tutorial({
        id: "short-o-hard-c-k",
        title: "短 o 与硬音 c、k",
        mode: "看字母拼读",
        summary: "认识短 o，并用相邻元音辨认 c 和 k 的常见 /k/ 音。",
        explanation: "在 hot、cot 这类词里，o 常表示英式短音 /ɒ/。字母 c 在 a、o、u 前常读 /k/，k 也常用于 e、i 前；先读出声音，不要把字母名称带进单词。",
        targetSound: { ipa: "/ɒ/", word: "cot" },
        examples: [
          example("cot", "/kɒt/", [["c", "/k/"], ["o", "/ɒ/"], ["t", "/t/"]], "c 在 o 前读 /k/，o 是短元音。"),
          example("dog", "/dɒɡ/", [["d", "/d/"], ["o", "/ɒ/"], ["g", "/ɡ/"]], "短 o 也出现在 dog 的中间。"),
          example("kit", "/kɪt/", [["k", "/k/"], ["i", "/ɪ/"], ["t", "/t/"]], "k 常见于 i 前，仍表示 /k/。"),
        ],
      }),
      tutorial({
        id: "short-e-u-ck-r",
        title: "短 e、短 u 与词尾 ck",
        mode: "看字母拼读",
        summary: "比较 /e/ 和 /ʌ/，再观察短元音后 /k/ 的常见写法。",
        explanation: "bed 中的 e 常读 /e/，sun 中的 u 常读 /ʌ/。短元音后以 /k/ 结尾的短词常写 ck；这个位置线索有帮助，但也要记住像 milk 这样的其他拼法。",
        targetSound: { ipa: "/e/", word: "bed" },
        examples: [
          example("bed", "/bed/", [["b", "/b/"], ["e", "/e/"], ["d", "/d/"]], "e 在这个闭音节中读 /e/。"),
          example("sun", "/sʌn/", [["s", "/s/"], ["u", "/ʌ/"], ["n", "/n/"]], "短 u 的口型放松，舌头位于口腔中部。"),
          example("duck", "/dʌk/", [["d", "/d/"], ["u", "/ʌ/"], ["ck", "/k/"]], "短元音后，词尾 /k/ 常写作 ck。"),
          example("red", "/red/", [["r", "/r/"], ["e", "/e/"], ["d", "/d/"]], "r 在词首发音；这里采用英式非卷舌词尾体系。"),
        ],
      }),
      tutorial({
        id: "high-frequency-consonants",
        title: "补齐常见辅音音",
        mode: "看字母拼读",
        summary: "把 b、h、f、l 等高频辅音放进熟悉的短词里练读。",
        explanation: "辅音通常发音短而清楚，读的时候避免在音后附加一个 /ə/。例如 /b/ 后不要读成“bə”。把辅音和短元音直接连接，会更容易拼出短词。",
        targetSound: { ipa: "/h/", word: "hat" },
        examples: [
          example("hat", "/hæt/", [["h", "/h/"], ["a", "/æ/"], ["t", "/t/"]], "气流从喉部轻轻呼出，马上接到元音。"),
          example("big", "/bɪɡ/", [["b", "/b/"], ["i", "/ɪ/"], ["g", "/ɡ/"]], "双唇先闭合，再短促释放 /b/。"),
          example("fish", "/fɪʃ/", [["f", "/f/"], ["i", "/ɪ/"], ["sh", "/ʃ/"]], "f 与 sh 都是摩擦音，但口腔位置不同。"),
          example("leg", "/leɡ/", [["l", "/l/"], ["e", "/e/"], ["g", "/ɡ/"]], "舌尖接触齿龈，气流从舌头两侧通过。"),
        ],
      }),
    ],
  },
  {
    id: "level-2",
    displayCode: "02",
    title: "Level 2 · 较少见辅音与二合字母",
    description: "补齐辅音拼读，并学习两个字母组合成一个辅音音的常见情形。",
    tutorials: [
      tutorial({
        id: "remaining-consonants",
        title: "辨认 v、w、y、z、j、x、q",
        mode: "看字母拼读",
        summary: "留意相似口型、字母名称和字母组合带来的差别。",
        explanation: "v 和 w 的发音位置不同：v 有齿唇摩擦，w 从圆唇快速滑出。字母 y 在词首常表示 /j/；x 常表示 /ks/，q 多和 u 一起表示 /kw/。这些组合不都等于一个音。",
        targetSound: { ipa: "/v/", word: "van" },
        examples: [
          example("van", "/væn/", [["v", "/v/"], ["a", "/æ/"], ["n", "/n/"]], "上齿轻触下唇，声带振动。"),
          example("yes", "/jes/", [["y", "/j/"], ["e", "/e/"], ["s", "/s/"]], "词首 y 在 yes 中是辅音音 /j/。"),
          example("box", "/bɒks/", [["b", "/b/"], ["o", "/ɒ/"], ["x", "/ks/"]], "词尾 x 通常包含 /k/ 和 /s/ 两个连续语音。"),
          example("quit", "/kwɪt/", [["qu", "/kw/"], ["i", "/ɪ/"], ["t", "/t/"]], "qu 通常表示 /kw/ 连缀，不要漏掉其中一个音。"),
        ],
      }),
      tutorial({
        id: "consonant-digraphs",
        title: "辅音二合字母：sh、ch、th、ng",
        mode: "看字母拼读",
        summary: "识别两个字母共同表示一个辅音音的拼写。",
        explanation: "sh 通常表示 /ʃ/，ch 常表示 /tʃ/；th 可以是清音 /θ/ 或浊音 /ð/。ng 常在词尾表示 /ŋ/。看到二合字母时，把整组看作一个拼写单位，但仍要根据词语确认读音。",
        targetSound: { ipa: "/ʃ/", word: "ship" },
        examples: [
          example("ship", "/ʃɪp/", [["sh", "/ʃ/"], ["i", "/ɪ/"], ["p", "/p/"]], "sh 两个字母合起来表示一个音 /ʃ/。"),
          example("chip", "/tʃɪp/", [["ch", "/tʃ/"], ["i", "/ɪ/"], ["p", "/p/"]], "ch 是先阻塞再摩擦释放的一个音。"),
          example("thin", "/θɪn/", [["th", "/θ/"], ["i", "/ɪ/"], ["n", "/n/"]], "thin 的 th 是不振动声带的 /θ/。"),
          example("this", "/ðɪs/", [["th", "/ð/"], ["i", "/ɪ/"], ["s", "/s/"]], "this 的 th 是声带振动的 /ð/。"),
          example("sing", "/sɪŋ/", [["s", "/s/"], ["i", "/ɪ/"], ["ng", "/ŋ/"]], "词尾 ng 通常合读为鼻音 /ŋ/。"),
        ],
      }),
    ],
  },
  {
    id: "level-3",
    displayCode: "03",
    title: "Level 3 · 元音组合与复杂字素",
    description: "扩展元音字母组合、r 控制元音、双元音与较复杂的多字母拼写。",
    tutorials: [
      tutorial({
        id: "vowel-teams",
        title: "常见长元音组合：ai、ee、igh、oa、oo",
        mode: "看字母拼读",
        summary: "先把常见元音组合整体识别，再用整个单词核对声音。",
        explanation: "两个或三个字母可以组合表示一个元音。ai 常见于词中，ay 常见于词尾；ee、igh、oa 也常对应稳定的长元音。oo 可能有不同读音，不能只凭拼写套用单一规则。",
        targetSound: { ipa: "/eɪ/", word: "rain" },
        examples: [
          example("rain", "/reɪn/", [["r", "/r/"], ["ai", "/eɪ/"], ["n", "/n/"]], "ai 在 rain 中表示一个元音 /eɪ/。"),
          example("green", "/ɡriːn/", [["g", "/ɡ/"], ["r", "/r/"], ["ee", "/iː/"], ["n", "/n/"]], "ee 两个字母共同表示 /iː/。"),
          example("night", "/naɪt/", [["n", "/n/"], ["igh", "/aɪ/"], ["t", "/t/"]], "igh 三个字母在 night 中表示一个元音。"),
          example("boat", "/bəʊt/", [["b", "/b/"], ["oa", "/əʊ/"], ["t", "/t/"]], "oa 常见地表示 /əʊ/。"),
          example("moon", "/muːn/", [["m", "/m/"], ["oo", "/uː/"], ["n", "/n/"]], "moon 中的 oo 读 /uː/；book 中的 oo 不同。"),
        ],
        note: "长元音是教学中的拼读名称，描述常见对应关系，不代表所有长元音都按同一时长发音。",
      }),
      tutorial({
        id: "r-controlled-vowels",
        title: "元音字母和 r 的组合",
        mode: "看字母拼读",
        summary: "ar、or 和 er、ir、ur 常作为整体辨认。",
        explanation: "元音字母后接 r 时，常形成不同于短元音的组合。英式非卷舌口音中，car 的词尾 r 通常不发音；美式英语常保留 r 音。学习时先选定口音，再稳定模仿。",
        targetSound: { ipa: "/ɑː/", word: "car" },
        examples: [
          example("car", "/kɑː/", [["c", "/k/"], ["ar", "/ɑː/"]], "英式常见读法中，词尾 r 不单独发音。"),
          example("bird", "/bɜːd/", [["b", "/b/"], ["ir", "/ɜː/"], ["d", "/d/"]], "ir 在 bird 中表示中央长元音。"),
          example("turn", "/tɜːn/", [["t", "/t/"], ["ur", "/ɜː/"], ["n", "/n/"]], "ur 在 turn 中与 bird 的 ir 音近似。"),
          example("short", "/ʃɔːt/", [["sh", "/ʃ/"], ["or", "/ɔː/"], ["t", "/t/"]], "or 是另一个常见的 r 控制元音拼写。"),
        ],
        note: "卷舌与非卷舌口音的 /r/ 差异明显；本课例词主要采用英式音标。",
      }),
      tutorial({
        id: "diphthongs",
        title: "双元音：听见舌位的滑动",
        mode: "看字母拼读",
        summary: "双元音在一个音节中从一个元音位置滑向另一个位置。",
        explanation: "发双元音时，口型和舌位会连续移动，不要把两个部分拆成两个音节。oi、oy 常表示 /ɔɪ/；ou、ow 可以表示 /aʊ/，而词尾 ow 也可能表示 /əʊ/。",
        targetSound: { ipa: "/ɔɪ/", word: "coin" },
        examples: [
          example("coin", "/kɔɪn/", [["c", "/k/"], ["oi", "/ɔɪ/"], ["n", "/n/"]], "oi 在 coin 中表示一个双元音。"),
          example("boy", "/bɔɪ/", [["b", "/b/"], ["oy", "/ɔɪ/"]], "同一个 /ɔɪ/ 也可以写成词尾 oy。"),
          example("shout", "/ʃaʊt/", [["sh", "/ʃ/"], ["ou", "/aʊ/"], ["t", "/t/"]], "ou 在 shout 中表示 /aʊ/。"),
          example("snow", "/snəʊ/", [["s", "/s/"], ["n", "/n/"], ["ow", "/əʊ/"]], "ow 在 snow 中与 cow 的读音不同。"),
        ],
        note: "同一拼写可能对应不同元音；用例词、音节位置和已知词汇交叉判断。",
      }),
      tutorial({
        id: "complex-vowel-teams",
        title: "较复杂元音组合：ear、air、ure",
        mode: "看字母拼读",
        summary: "用熟悉的词学习较长拼写，并注意口音变化。",
        explanation: "ear、air、ure 常表示一个整体的元音组合。ear 可以对应 /ɪə/，air 常对应 /eə/；传统英式音标把 pure 中的元音记为 /ʊə/，但现代口音中读法差异较大。",
        targetSound: { ipa: "/ɪə/", word: "near" },
        examples: [
          example("near", "/nɪə/", [["n", "/n/"], ["ear", "/ɪə/"]], "ear 在 near 中由前元音滑向中央位置。"),
          example("chair", "/tʃeə/", [["ch", "/tʃ/"], ["air", "/eə/"]], "air 在 chair 中表示集中双元音。"),
          example("pure", "/pjʊə/", [["p", "/p/"], ["ure", "/jʊə/"]], "ure 在传统英式注音中包含 /jʊə/；现代口音常有变化。"),
        ],
        note: "现代英式英语中，/ɪə/、/eə/、/ʊə/ 的实际读音和合并情况因地区、年龄而异。",
      }),
    ],
  },
  {
    id: "level-4",
    displayCode: "04",
    title: "Level 4 · 辅音连缀",
    description: "练习词首双辅音、三辅音和词尾辅音组合；相邻辅音各自保留声音。",
    tutorials: [
      tutorial({
        id: "consonant-blends",
        title: "词首 L 连缀：bl、cl、fl、gl、pl、sl",
        mode: "看字母拼读",
        summary: "读清每个辅音，再连续滑入后面的元音。",
        explanation: "连缀不是一个新的辅音音。bl 中的 /b/ 和 /l/ 都要听见，读的时候让两个音紧挨着，不要在中间塞入 /ə/。",
        targetSound: { ipa: "/bl/", word: "black" },
        examples: [
          example("black", "/blæk/", [["b", "/b/"], ["l", "/l/"], ["a", "/æ/"], ["ck", "/k/"]], "b、l 各自发音，随后连接到短 a。"),
          example("clap", "/klæp/", [["c", "/k/"], ["l", "/l/"], ["a", "/æ/"], ["p", "/p/"]], "cl 中的两个声音都要保留。"),
          example("flag", "/flæɡ/", [["f", "/f/"], ["l", "/l/"], ["a", "/æ/"], ["g", "/ɡ/"]], "从摩擦音 /f/ 直接滑到 /l/。"),
          example("sled", "/sled/", [["s", "/s/"], ["l", "/l/"], ["e", "/e/"], ["d", "/d/"]], "sl 是另一个常见的词首连缀。"),
        ],
      }),
      tutorial({
        id: "r-blends",
        title: "词首 R 连缀：br、cr、dr、fr、gr、tr",
        mode: "看字母拼读",
        summary: "把词首辅音和 /r/ 连起来，不在中间增加元音。",
        explanation: "br、gr、tr 等组合中的两个辅音都能听见。英语 /r/ 的舌位不需要碰到齿龈；先轻短地起辅音，再进入元音。",
        targetSound: { ipa: "/gr/", word: "grin" },
        examples: [
          example("frog", "/frɒɡ/", [["f", "/f/"], ["r", "/r/"], ["o", "/ɒ/"], ["g", "/ɡ/"]], "f 和 r 连续出现，各自保留。"),
          example("grin", "/ɡrɪn/", [["g", "/ɡ/"], ["r", "/r/"], ["i", "/ɪ/"], ["n", "/n/"]], "从 /g/ 平滑进入 /r/ 和短 i。"),
          example("tree", "/triː/", [["t", "/t/"], ["r", "/r/"], ["ee", "/iː/"]], "辅音连缀后可以接长元音。"),
        ],
      }),
      tutorial({
        id: "s-blends",
        title: "词首 S 连缀：sp、st、sk、sm、sn、sw",
        mode: "看字母拼读",
        summary: "保留 /s/，再读后面的辅音，不要把整组当成一个新音。",
        explanation: "stop 的开头含 /s/ 和 /t/ 两个连续辅音。英语词首 s 连缀前不需要加元音；慢读时可以稍微拉开两个音，熟悉后再自然合读。",
        targetSound: { ipa: "/st/", word: "stop" },
        examples: [
          example("stop", "/stɒp/", [["s", "/s/"], ["t", "/t/"], ["o", "/ɒ/"], ["p", "/p/"]], "起始的 s、t 都发音。"),
          example("spin", "/spɪn/", [["s", "/s/"], ["p", "/p/"], ["i", "/ɪ/"], ["n", "/n/"]], "不要在 /s/ 和 /p/ 之间加元音。"),
          example("swim", "/swɪm/", [["s", "/s/"], ["w", "/w/"], ["i", "/ɪ/"], ["m", "/m/"]], "sw 里的 /w/ 接在 /s/ 后面。"),
          example("snack", "/snæk/", [["s", "/s/"], ["n", "/n/"], ["a", "/æ/"], ["ck", "/k/"]], "sn 是一个包含两个声音的连缀。"),
        ],
      }),
      tutorial({
        id: "other-initial-blends",
        title: "其他词首连缀：tw、dw、qu 等",
        mode: "看字母拼读",
        summary: "把拼写组合还原成连续的辅音音，而不是机械地数字母。",
        explanation: "twin 的 tw 含两个辅音；quit 的 qu 通常表示 /kw/，也含两个语音。读这类词时，逐音确认后马上连接元音。",
        targetSound: { ipa: "/kw/", word: "quick" },
        examples: [
          example("twin", "/twɪn/", [["t", "/t/"], ["w", "/w/"], ["i", "/ɪ/"], ["n", "/n/"]], "tw 是两个辅音连续发音。"),
          example("quick", "/kwɪk/", [["qu", "/kw/"], ["i", "/ɪ/"], ["ck", "/k/"]], "qu 常对应 /kw/，不是单个元音或单个辅音。"),
          example("dwell", "/dwel/", [["d", "/d/"], ["w", "/w/"], ["e", "/e/"], ["ll", "/l/"]], "dw 在词首不常见，但两个辅音仍各自可辨。"),
        ],
        note: "连缀的定义看语音数量；字母组合 qu 通常代表 /k/ 加 /w/ 两个音。",
      }),
      tutorial({
        id: "triple-initial-blends",
        title: "词首三辅音连缀：scr、spl、spr、str",
        mode: "看字母拼读",
        summary: "按顺序读出三个辅音，再接元音和词尾。",
        explanation: "三辅音连缀通常可以拆成已熟悉的组合，例如 s 加一个辅音连缀。先逐个读清，再减少停顿，最后读成自然的词首。",
        targetSound: { ipa: "/str/", word: "strap" },
        examples: [
          example("strap", "/stræp/", [["s", "/s/"], ["t", "/t/"], ["r", "/r/"], ["a", "/æ/"], ["p", "/p/"]], "词首依次含 /s/、/t/、/r/。"),
          example("spring", "/sprɪŋ/", [["s", "/s/"], ["p", "/p/"], ["r", "/r/"], ["i", "/ɪ/"], ["ng", "/ŋ/"]], "先稳住 spr，再连到短 i。"),
          example("splash", "/splæʃ/", [["s", "/s/"], ["p", "/p/"], ["l", "/l/"], ["a", "/æ/"], ["sh", "/ʃ/"]], "词首三个辅音都发音，词尾 sh 是一个音。"),
          example("screen", "/skriːn/", [["s", "/s/"], ["c", "/k/"], ["r", "/r/"], ["ee", "/iː/"], ["n", "/n/"]], "scr 中的 c 表示 /k/。"),
        ],
      }),
      tutorial({
        id: "final-consonant-clusters",
        title: "词尾辅音连缀：nd、mp、st、sk",
        mode: "看字母拼读",
        summary: "读完元音后，词尾每个辅音也要发出来。",
        explanation: "词尾辅音群容易被吞掉。读到元音后，要把结尾的两个或多个辅音完整保留；可以先慢读，再逐渐缩短音与音之间的间隔。",
        targetSound: { ipa: "/nd/", word: "hand" },
        examples: [
          example("hand", "/hænd/", [["h", "/h/"], ["a", "/æ/"], ["n", "/n/"], ["d", "/d/"]], "结尾 n、d 两个音都要听见。"),
          example("lamp", "/læmp/", [["l", "/l/"], ["a", "/æ/"], ["m", "/m/"], ["p", "/p/"]], "mp 是两个连续的词尾辅音。"),
          example("next", "/nekst/", [["n", "/n/"], ["e", "/e/"], ["x", "/ks/"], ["t", "/t/"]], "next 的 x 对应 /k/ 和 /s/，随后还有 /t/。"),
          example("milk", "/mɪlk/", [["m", "/m/"], ["i", "/ɪ/"], ["l", "/l/"], ["k", "/k/"]], "词尾 lk 两个音都不能省略。"),
        ],
      }),
    ],
  },
  {
    id: "level-5",
    displayCode: "05",
    title: "Level 5 · 短元音韵脚词族",
    description: "用相同的元音和词尾对照新词，只替换词首声音，建立快速识读和押韵意识。",
    tutorials: [
      tutorial({
        id: "short-a-word-families",
        title: "短 a 词族：-at、-an、-ap",
        mode: "读写结合",
        summary: "先读熟共享的韵脚，再替换首音组成新词。",
        explanation: "韵脚包括元音和它后面的辅音。cat、hat 共享 -at；掌握这一块后，只需确认开头声音，就能更快认读同族新词。",
        targetSound: { ipa: "/æt/", word: "cat" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["at", "/æt/"]], "首音 /k/ 加韵脚 /æt/。"),
          example("man", "/mæn/", [["m", "/m/"], ["an", "/æn/"]], "首音变化，短 a 与 n 结尾保持。"),
          example("map", "/mæp/", [["m", "/m/"], ["ap", "/æp/"]], "共享韵脚有助于快速比较押韵词。"),
        ],
        blendDemo: example("hat", "/hæt/", [["h", "/h/"], ["at", "/æt/"]], "固定 -at，只替换开头，得到 hat。"),
      }),
      tutorial({
        id: "short-e-word-families",
        title: "短 e 词族：-et、-en、-ed",
        mode: "读写结合",
        summary: "辨认 /e/，再按韵脚寻找押韵或近似押韵的短词。",
        explanation: "短 e 词族可以帮助练习 /e/ 和常见词尾。先把元音发清楚，再比较每个词末尾辅音是否相同；不同尾音会改变韵脚。",
        targetSound: { ipa: "/e/", word: "pet" },
        examples: [
          example("pet", "/pet/", [["p", "/p/"], ["et", "/et/"]], "首音 /p/ 加 -et。"),
          example("ten", "/ten/", [["t", "/t/"], ["en", "/en/"]], "en 词尾常见于短 e 词族。"),
          example("red", "/red/", [["r", "/r/"], ["ed", "/ed/"]], "这里的 ed 是词的韵脚，不是过去式后缀分析。"),
        ],
      }),
      tutorial({
        id: "short-i-word-families",
        title: "短 i 词族：-it、-in、-ip",
        mode: "读写结合",
        summary: "比较 /ɪ/ 和词尾辅音，练习分辨相近短词。",
        explanation: "sit、pin、lip 等词都有短促的 /ɪ/。读词族时，不要只看相同元音；词首和词尾的辅音仍然决定具体是哪一个词。",
        targetSound: { ipa: "/ɪ/", word: "sit" },
        examples: [
          example("sit", "/sɪt/", [["s", "/s/"], ["it", "/ɪt/"]], "首音 /s/ 加 -it。"),
          example("pin", "/pɪn/", [["p", "/p/"], ["in", "/ɪn/"]], "替换首音后形成另一个常见词。"),
          example("lip", "/lɪp/", [["l", "/l/"], ["ip", "/ɪp/"]], "把 /ɪp/ 当作韵脚识别，再确认首音。"),
        ],
      }),
      tutorial({
        id: "short-o-word-families",
        title: "短 o 词族：-ot、-op、-og",
        mode: "读写结合",
        summary: "在短词中听辨英式 /ɒ/，并比较词尾的变化。",
        explanation: "hot、top、dog 等词常含短 o /ɒ/。固定元音与部分词尾后，换一个首音能组成新词；注意 hot 的 t 和 dog 的 g 不能混淆。",
        targetSound: { ipa: "/ɒ/", word: "hot" },
        examples: [
          example("hot", "/hɒt/", [["h", "/h/"], ["ot", "/ɒt/"]], "首音 /h/ 加 -ot。"),
          example("top", "/tɒp/", [["t", "/t/"], ["op", "/ɒp/"]], "短 o 相同，词尾从 t 换成 p。"),
          example("dog", "/dɒɡ/", [["d", "/d/"], ["og", "/ɒɡ/"]], "og 词族还包括 log、fog 等常见词。"),
        ],
      }),
      tutorial({
        id: "short-u-word-families",
        title: "短 u 词族：-ut、-un、-ug",
        mode: "读写结合",
        summary: "稳定读出 /ʌ/，再用韵脚对照构成新词。",
        explanation: "短 u 常见于 sun、cup 这类闭音节词。不要把 /ʌ/ 读成字母 U 的名称；练习时对照同一韵脚，只改变词首声音。",
        targetSound: { ipa: "/ʌ/", word: "sun" },
        examples: [
          example("sun", "/sʌn/", [["s", "/s/"], ["un", "/ʌn/"]], "首音 /s/ 加 -un。"),
          example("cup", "/kʌp/", [["c", "/k/"], ["up", "/ʌp/"]], "c 在 u 前表示 /k/。"),
          example("bug", "/bʌɡ/", [["b", "/b/"], ["ug", "/ʌɡ/"]], "ug 词族可以继续扩展到 hug、mug。"),
        ],
      }),
    ],
  },
  {
    id: "level-6",
    displayCode: "06",
    title: "Level 6 · Magic E 与长元音拼写",
    description: "学习分离双字母模式，并发现一个长元音可以有多种常见拼法。",
    tutorials: [
      tutorial({
        id: "silent-e",
        title: "分离双字母：词尾 e 改变前面的元音",
        mode: "看字母拼读",
        summary: "词尾 e 通常不发音，但会影响前面元音字母的读法。",
        explanation: "a_e、i_e、o_e 等模式中，词尾 e 和前面的元音字母一起表示一个元音，辅音夹在中间。把这一组当作整体线索，不要单独读出末尾 e。",
        targetSound: { ipa: "/eɪ/", word: "make" },
        examples: [
          example("make", "/meɪk/", [["m", "/m/"], ["a_e", "/eɪ/"], ["k", "/k/"]], "a_e 中间隔着辅音，合起来表示 /eɪ/。"),
          example("these", "/ðiːz/", [["th", "/ð/"], ["e_e", "/iː/"], ["s", "/z/"]], "e_e 常见地表示 /iː/。"),
          example("time", "/taɪm/", [["t", "/t/"], ["i_e", "/aɪ/"], ["m", "/m/"]], "i_e 常见地表示 /aɪ/。"),
          example("home", "/həʊm/", [["h", "/h/"], ["o_e", "/əʊ/"], ["m", "/m/"]], "o_e 常见地表示 /əʊ/。"),
        ],
        note: "词尾 e 还有其他拼写作用，且有例外；遇到新词时仍需核对发音。",
      }),
      tutorial({
        id: "long-a-spellings",
        title: "长 A /eɪ/：a_e、ai、ay",
        mode: "听音拆分与拼写",
        summary: "同一个元音可以出现在词中、词尾或分离双字母拼写里。",
        explanation: "/eɪ/ 常写成 a_e、ai 或 ay。位置是有用的线索：ai 常在词中，ay 常在词尾；拼写词时还要结合熟词和词形。",
        targetSound: { ipa: "/eɪ/", word: "day" },
        examples: [
          example("cake", "/keɪk/", [["c", "/k/"], ["a_e", "/eɪ/"], ["k", "/k/"]], "a_e 表示 /eɪ/，末尾 e 不单独发音。"),
          example("rain", "/reɪn/", [["r", "/r/"], ["ai", "/eɪ/"], ["n", "/n/"]], "ai 常用于词中。"),
          example("day", "/deɪ/", [["d", "/d/"], ["ay", "/eɪ/"]], "ay 常用于词尾。"),
        ],
      }),
      tutorial({
        id: "long-e-spellings",
        title: "长 E /iː/：ee、ea、e_e",
        mode: "听音拆分与拼写",
        summary: "比较几种常见的 /iː/ 拼写，留意 ea 也有其他读音。",
        explanation: "see、team、these 中的元音都接近 /iː/，但拼写分别是 ee、ea、e_e。先根据词中位置作出合理猜测，再用熟词或词典录音确认。",
        targetSound: { ipa: "/iː/", word: "see" },
        examples: [
          example("see", "/siː/", [["s", "/s/"], ["ee", "/iː/"]], "ee 两个字母表示一个元音。"),
          example("team", "/tiːm/", [["t", "/t/"], ["ea", "/iː/"], ["m", "/m/"]], "ea 在 team 中读 /iː/。"),
          example("these", "/ðiːz/", [["th", "/ð/"], ["e_e", "/iː/"], ["s", "/z/"]], "e_e 是分离双字母模式。"),
        ],
        note: "ea 也会读 /e/ 或 /eɪ/，例如 head、great；在 Level 7 继续比较。",
      }),
      tutorial({
        id: "long-i-spellings",
        title: "长 I /aɪ/：i_e、igh、y、ie",
        mode: "听音拆分与拼写",
        summary: "用词中位置和词形线索选择常见拼写。",
        explanation: "/aɪ/ 可以写成 i_e、igh、y 或 ie。igh 常见于词中，y 常见于词尾；ie 可见于 pie。声音相同不代表拼写可以互换。",
        targetSound: { ipa: "/aɪ/", word: "night" },
        examples: [
          example("time", "/taɪm/", [["t", "/t/"], ["i_e", "/aɪ/"], ["m", "/m/"]], "i_e 中的末尾 e 不发音。"),
          example("night", "/naɪt/", [["n", "/n/"], ["igh", "/aɪ/"], ["t", "/t/"]], "igh 三个字母共同表示一个元音。"),
          example("fly", "/flaɪ/", [["f", "/f/"], ["l", "/l/"], ["y", "/aɪ/"]], "词尾 y 在 fly 中表示 /aɪ/。"),
          example("pie", "/paɪ/", [["p", "/p/"], ["ie", "/aɪ/"]], "ie 在 pie 中表示 /aɪ/。"),
        ],
      }),
      tutorial({
        id: "long-o-spellings",
        title: "长 O /əʊ/：o_e、oa、ow",
        mode: "听音拆分与拼写",
        summary: "比较分离双字母、词中 oa 和词尾 ow。",
        explanation: "英式 /əʊ/ 常见拼写包括 o_e、oa 和 ow。oak 一类词常见 oa，snow 一类词常见词尾 ow；ow 也可以表示 /aʊ/，要用单词确认。",
        targetSound: { ipa: "/əʊ/", word: "home" },
        examples: [
          example("home", "/həʊm/", [["h", "/h/"], ["o_e", "/əʊ/"], ["m", "/m/"]], "o_e 表示 /əʊ/。"),
          example("road", "/rəʊd/", [["r", "/r/"], ["oa", "/əʊ/"], ["d", "/d/"]], "oa 在 road 中表示 /əʊ/。"),
          example("snow", "/snəʊ/", [["s", "/s/"], ["n", "/n/"], ["ow", "/əʊ/"]], "词尾 ow 在 snow 中表示 /əʊ/。"),
        ],
      }),
      tutorial({
        id: "long-u-yoo-spellings",
        title: "长 U /juː/：u_e、ue、ew",
        mode: "听音拆分与拼写",
        summary: "辨认带 /j/ 起始的长 U，并和 /uː/ 区分。",
        explanation: "在部分英式读音中，cube、cue、new 的元音含 /j/ 滑音，记作 /juː/。不同辅音环境和口音会让部分单词省去 /j/；学习时以实际词音为准。",
        targetSound: { ipa: "/juː/", word: "cube" },
        examples: [
          example("cube", "/kjuːb/", [["c", "/k/"], ["u_e", "/juː/"], ["b", "/b/"]], "u_e 在 cube 中表示 /juː/。"),
          example("cue", "/kjuː/", [["c", "/k/"], ["ue", "/juː/"]], "ue 在 cue 中表示 /juː/。"),
          example("new", "/njuː/", [["n", "/n/"], ["ew", "/juː/"]], "ew 在 new 中表示 /juː/。"),
        ],
        note: "在 /t/、/d/、/n/ 等辅音后，部分口音会弱化或省略 /j/。",
      }),
      tutorial({
        id: "long-u-oo-spellings",
        title: "长 U /uː/：oo、ue、ew、u_e",
        mode: "听音拆分与拼写",
        summary: "比较几种表示 /uː/ 的拼写，并与 /juː/ 对照。",
        explanation: "moon、blue、true 等词中常见 /uː/。oo、ue、ew、u_e 都可能表示这个声音；与上一课相比，这里没有明显的 /j/ 起始滑音。",
        targetSound: { ipa: "/uː/", word: "moon" },
        examples: [
          example("moon", "/muːn/", [["m", "/m/"], ["oo", "/uː/"], ["n", "/n/"]], "oo 在 moon 中表示 /uː/。"),
          example("blue", "/bluː/", [["b", "/b/"], ["l", "/l/"], ["ue", "/uː/"]], "ue 在 blue 中表示 /uː/。"),
          example("true", "/truː/", [["t", "/t/"], ["r", "/r/"], ["ue", "/uː/"]], "true 的 ue 也表示 /uː/。"),
          example("flute", "/fluːt/", [["f", "/f/"], ["l", "/l/"], ["u_e", "/uː/"], ["t", "/t/"]], "u_e 在 flute 中表示 /uː/。"),
        ],
      }),
    ],
  },
  {
    id: "level-7",
    displayCode: "07",
    title: "Level 7 · 一个拼写，多种读音",
    description: "遇到多音字素时综合使用上下文、熟词、音节和词源线索，避免把规则当成绝对答案。",
    tutorials: [
      tutorial({
        id: "hard-and-soft-c",
        title: "字母 c：/k/ 和 /s/",
        mode: "读写结合",
        summary: "c 在 a、o、u 前常读 /k/，在 e、i、y 前常读 /s/。",
        explanation: "比较 cat 和 city 的首音，可以发现 c 的读音会随后面的字母变化。这个线索很常用，但拼读仍需核对完整单词，因为英语存在例外。",
        targetSound: { ipa: "/s/", word: "city" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["a", "/æ/"], ["t", "/t/"]], "c 在 a 前通常读 /k/。"),
          example("city", "/ˈsɪti/", [["c", "/s/"], ["i", "/ɪ/"], ["t", "/t/"], ["y", "/i/"]], "c 在 i 前通常读 /s/。"),
          example("cycle", "/ˈsaɪkəl/", [["c", "/s/"], ["y", "/aɪ/"], ["c", "/k/"], ["l", "/l/"], ["e", "/ə/"]], "同一个词里的两个 c 可以读不同的音。"),
        ],
      }),
      tutorial({
        id: "hard-and-soft-g",
        title: "字母 g：/ɡ/ 和 /dʒ/",
        mode: "读写结合",
        summary: "比较 g 在不同元音字母前的读法，并留意常见例外。",
        explanation: "g 在 a、o、u 前常读 /ɡ/；在 e、i、y 前有时读 /dʒ/。这只是概率线索，像 get 这样的词说明 g 在 e 前仍可能读 /ɡ/。",
        targetSound: { ipa: "/dʒ/", word: "gem" },
        examples: [
          example("game", "/ɡeɪm/", [["g", "/ɡ/"], ["a_e", "/eɪ/"], ["m", "/m/"]], "g 在 a 前通常读 /ɡ/。"),
          example("gem", "/dʒem/", [["g", "/dʒ/"], ["e", "/e/"], ["m", "/m/"]], "g 在 e 前常见软音 /dʒ/。"),
          example("get", "/ɡet/", [["g", "/ɡ/"], ["e", "/e/"], ["t", "/t/"]], "get 是 g 在 e 前仍读 /ɡ/ 的常见例外。"),
        ],
        note: "字母后的 e、i、y 是判断线索，不是必然规则。",
      }),
      tutorial({
        id: "ea-pronunciation-options",
        title: "字母组合 ea：/iː/、/e/、/eɪ/",
        mode: "读写结合",
        summary: "ea 的读音需要靠熟词和语境判断。",
        explanation: "ea 在 sea 中读 /iː/，在 head 中读 /e/，在 great 中读 /eɪ/。单看 ea 无法总是推出读音；遇到新词时，把常见读法作为候选，再核对词典。",
        targetSound: { ipa: "/iː/", word: "sea" },
        examples: [
          example("sea", "/siː/", [["s", "/s/"], ["ea", "/iː/"]], "ea 的常见读法之一是 /iː/。"),
          example("head", "/hed/", [["h", "/h/"], ["ea", "/e/"], ["d", "/d/"]], "head 中的 ea 读 /e/。"),
          example("great", "/ɡreɪt/", [["g", "/ɡ/"], ["r", "/r/"], ["ea", "/eɪ/"], ["t", "/t/"]], "great 中的 ea 读 /eɪ/。"),
        ],
      }),
      tutorial({
        id: "letter-a-options",
        title: "字母 a：短音、长音和弱读",
        mode: "读写结合",
        summary: "a 的声音取决于拼写模式、重音和所在音节。",
        explanation: "a 可以出现在短元音 /æ/、长元音 /eɪ/、/ɑː/ 或非重读的 /ə/ 中。不要单凭字母决定读音；先找重音和字母组合，再听整个单词。",
        targetSound: { ipa: "/æ/", word: "cat" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["a", "/æ/"], ["t", "/t/"]], "闭音节中的 a 常读 /æ/。"),
          example("name", "/neɪm/", [["n", "/n/"], ["a_e", "/eɪ/"], ["m", "/m/"]], "a_e 常见地表示 /eɪ/。"),
          example("father", "/ˈfɑːðə/", [["f", "/f/"], ["a", "/ɑː/"], ["th", "/ð/"], ["e", "/ə/"], ["r", "不发音"]], "father 的 a 在英式英语中读 /ɑː/。"),
          example("about", "/əˈbaʊt/", [["a", "/ə/"], ["b", "/b/"], ["ou", "/aʊ/"], ["t", "/t/"]], "非重读音节中的 a 常弱读为 /ə/。"),
        ],
      }),
      tutorial({
        id: "letter-o-options",
        title: "字母 o：短音、长音与特殊词",
        mode: "读写结合",
        summary: "通过多个熟词比较 o 的常见读音。",
        explanation: "英式英语中，o 可读 /ɒ/、/əʊ/、/ʌ/，少数常见词还读 /uː/。拼写模式提供线索，但 son、do 这样的词需要结合词汇记忆。",
        targetSound: { ipa: "/ɒ/", word: "hot" },
        examples: [
          example("hot", "/hɒt/", [["h", "/h/"], ["o", "/ɒ/"], ["t", "/t/"]], "短闭音节中的 o 常读 /ɒ/。"),
          example("home", "/həʊm/", [["h", "/h/"], ["o_e", "/əʊ/"], ["m", "/m/"]], "o_e 常见地表示 /əʊ/。"),
          example("son", "/sʌn/", [["s", "/s/"], ["o", "/ʌ/"], ["n", "/n/"]], "son 中的 o 是需要记住的常见特殊读法。"),
          example("do", "/duː/", [["d", "/d/"], ["o", "/uː/"]], "do 的 o 读 /uː/，不能套用短 o 规则。"),
        ],
      }),
      tutorial({
        id: "letter-u-options",
        title: "字母 u：/ʌ/、/ʊ/、/juː/ 和 /uː/",
        mode: "读写结合",
        summary: "比较 u 在闭音节、长元音模式和常见熟词中的发音。",
        explanation: "u 在 cup 中常读 /ʌ/，在 put 中读 /ʊ/，在 use 中常读 /juː/，在 blue 的组合中可以出现 /uː/。拼写能提示候选读音，但具体单词仍要确认。",
        targetSound: { ipa: "/ʌ/", word: "cup" },
        examples: [
          example("cup", "/kʌp/", [["c", "/k/"], ["u", "/ʌ/"], ["p", "/p/"]], "短 u 常读 /ʌ/。"),
          example("put", "/pʊt/", [["p", "/p/"], ["u", "/ʊ/"], ["t", "/t/"]], "put 是 u 读 /ʊ/ 的常见词。"),
          example("use", "/juːz/", [["u_e", "/juː/"], ["s", "/z/"]], "use 的 u_e 通常读 /juː/。"),
          example("blue", "/bluː/", [["b", "/b/"], ["l", "/l/"], ["ue", "/uː/"]], "blue 中的 ue 读 /uː/。"),
        ],
      }),
      tutorial({
        id: "letter-y-options",
        title: "字母 y：辅音音与多种元音",
        mode: "读写结合",
        summary: "y 在词首通常是辅音，在词尾常充当元音拼写。",
        explanation: "词首 yes 的 y 表示 /j/；词尾 y 在 gym、fly、happy 中分别对应不同元音。判断时关注音节位置和重音，必要时把词作为整体记住。",
        targetSound: { ipa: "/j/", word: "yes" },
        examples: [
          example("yes", "/jes/", [["y", "/j/"], ["e", "/e/"], ["s", "/s/"]], "词首 y 表示辅音音 /j/。"),
          example("gym", "/dʒɪm/", [["g", "/dʒ/"], ["y", "/ɪ/"], ["m", "/m/"]], "单音节词尾 y 可以表示 /ɪ/。"),
          example("fly", "/flaɪ/", [["f", "/f/"], ["l", "/l/"], ["y", "/aɪ/"]], "fly 中的 y 表示 /aɪ/。"),
          example("happy", "/ˈhæpi/", [["h", "/h/"], ["a", "/æ/"], ["p", "/p/"], ["p", "/p/"], ["y", "/i/"]], "多音节词词尾 y 常读 /i/。"),
        ],
      }),
    ],
  },
  {
    id: "transfer",
    displayCode: "练习",
    title: "把拼读策略用于新词",
    description: "将已学的字素、音节和拼写线索组合起来，并对不能可靠推断的词主动查证。",
    tutorials: [
      tutorial({
        id: "syllable-reading",
        title: "多音节词：分块读，再合起来",
        mode: "读写结合",
        summary: "先找元音拼写和熟悉部分，再逐块拼读整个单词。",
        explanation: "长词不必从头逐字母猜。先找熟悉的辅音组合、元音模式和词缀，再按音节分块读，最后合成整词。音节切分是线索，不是一套能机械解释所有单词的绝对规则。",
        targetSound: { ipa: "/ʌ/", word: "sunset" },
        examples: [
          example("sunset", "/ˈsʌnset/", [["sun", "/sʌn/"], ["set", "/set/"]], "两个熟悉的短词组合成两个音节块。"),
          example("napkin", "/ˈnæpkɪn/", [["nap", "/næp/"], ["kin", "/kɪn/"]], "分块后分别应用熟悉的短元音模式。"),
          example("fantastic", "/fænˈtæstɪk/", [["fan", "/fæn/"], ["tas", "/tæs/"], ["tic", "/tɪk/"]], "先找到熟悉的音节，再合读较长单词。"),
        ],
        note: "切分位置会受词素、发音和词源影响；遇到不确定的词应查词典。",
      }),
      tutorial({
        id: "spelling-options",
        title: "一个声音可能有多种拼写",
        mode: "听音拆分与拼写",
        summary: "结合声音、单词位置和拼写习惯选择字母组合。",
        explanation: "听音可以帮助确定词里有哪些声音，但不一定能唯一决定拼写。例如 /eɪ/ 可写成 a_e、ai 或 ay；/k/ 可写成 c、k 或 ck。位置线索有用，熟词记忆也很重要。",
        targetSound: { ipa: "/eɪ/", word: "rain" },
        examples: [
          example("make", "/meɪk/", [["m", "/m/"], ["a_e", "/eɪ/"], ["k", "/k/"]], "a_e 表示 /eɪ/。"),
          example("rain", "/reɪn/", [["r", "/r/"], ["ai", "/eɪ/"], ["n", "/n/"]], "ai 也表示 /eɪ/，常见于词中。"),
          example("day", "/deɪ/", [["d", "/d/"], ["ay", "/eɪ/"]], "ay 常见于词尾。"),
        ],
        note: "英语拼写包含历史和词形信息；发音相同的拼写不一定可以互换。",
      }),
      tutorial({
        id: "common-exceptions",
        title: "常见例外：先读熟悉部分，再查证",
        mode: "读写结合",
        summary: "拼读规律能缩小范围；遇到不规则词，用词典确认。",
        explanation: "英语拼写保留了不少历史形式。同一个字母组合在不同词中可能读音不同。先用已知音形关系读出可能的版本，再记下不规则部分，并通过可靠录音核对。",
        targetSound: { ipa: "/wʌ/", word: "one" },
        examples: [
          example("one", "/wʌn/", [["o", "/wʌ/"], ["n", "/n/"], ["e", "不发音"]], "one 的开头不能从最常见的 o 规则直接推出。"),
          example("said", "/sed/", [["s", "/s/"], ["ai", "/e/"], ["d", "/d/"]], "said 中的 ai 不读常见的 /eɪ/。"),
          example("have", "/hæv/", [["h", "/h/"], ["a", "/æ/"], ["v", "/v/"], ["e", "不发音"]], "have 末尾的 e 不会把 a 变成 /eɪ/。"),
        ],
        note: "自然拼读用于推断常见读音，不保证仅靠规则就能准确读出每个单词。",
      }),
    ],
  },
];

export const phonicsSources = [
  {
    label: "拼读树 · 自然拼读课程目录（七级学习范围）",
    href: "https://www.pindushu.com/course/phonics",
  },
  {
    label: "Institute of Education Sciences · Foundational Skills to Support Students in Kindergarten Through 3rd Grade",
    href: "https://ies.ed.gov/ncee/wwc/PracticeGuide/21",
  },
  {
    label: "Common Core State Standards · English Language Arts, Foundational Skills",
    href: "https://corestandards.org/wp-content/uploads/2023/09/ELA_Standards1.pdf",
  },
  {
    label: "Cambridge Dictionary · Pronunciation symbols and US/UK comparison",
    href: "https://dictionary.cambridge.org/us/help/phonetics.html",
  },
];
