export type PhonicsExample = {
  word: string;
  ipa: string;
  parts: Array<{ spelling: string; sound: string }>;
  meaning: string;
};

export type PhonicsPracticeTarget =
  | { kind: "spelling"; spelling: string; required?: boolean }
  | { kind: "consonant-sound"; required?: boolean };

export type PhonicsTutorial = {
  id: string;
  title: string;
  mode: "看字母拼读" | "听音拆分与拼写" | "读写结合";
  summary: string;
  explanation: string;
  targetSound: { ipa: string; word: string };
  examples: PhonicsExample[];
  practiceTargets?: PhonicsPracticeTarget[];
  blendDemo?: PhonicsExample;
  note?: string;
  canSkip?: boolean;
};

export type PhonicsStage = {
  id: string;
  displayCode: string;
  title: string;
  description: string;
  isCore?: boolean;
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
    id: "stage-0",
    displayCode: "起步",
    title: "起步参考 · 字母与发音",
    description: "区分字母名称和发音，建立“听音切分”与“见字合音”的双向拼读直觉。",
    isCore: false,
    tutorials: [
      tutorial({
        id: "letter-name-and-sound",
        title: "字母名称不等于单词里的发音",
        mode: "读写结合",
        summary: "字母名称用来认字母；读词时要找它在当前拼写中的实际声音。",
        explanation: "字母 A 的名称是 /eɪ/，但它在 cat 里读 /æ/。先看字母组合，再判断它在这个词里表示什么音；不要把字母名称直接连成单词。",
        targetSound: { ipa: "/æ/", word: "cat" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["a", "/æ/"], ["t", "/t/"]], "a 在 cat 中表示 /æ/，不是字母名称 /eɪ/。"),
          example("name", "/neɪm/", [["n", "/n/"], ["a_e", "/eɪ/"], ["m", "/m/"]], "在常见的 a_e 模式中，a 表示长音 /eɪ/，末尾 e 不发音。"),
          example("sat", "/sæt/", [["s", "/s/"], ["a", "/æ/"], ["t", "/t/"]], "从首辅音顺畅滑入短元音 /æ/，最后轻落 /t/。"),
        ],
        canSkip: true,
      }),
      tutorial({
        id: "hear-segment-spell",
        title: "听音拆分，再对应拼写",
        mode: "听音拆分与拼写",
        summary: "拼写时从听到的声音出发，按顺序找字母或字母组合；阅读时则反向连缀成词。",
        explanation: "先完整听一个词，按顺序数清语音数量，最后为每个语音选择拼写。阅读的方向相反：从拼写找声音，再把声音连起来。注意一个音可能由多个字母表示。",
        targetSound: { ipa: "/m/", word: "map" },
        examples: [
          example("sun", "/sʌn/", [["s", "/s/"], ["u", "/ʌ/"], ["n", "/n/"]], "听到三个音 /s/-/ʌ/-/n/ 后，按顺序写成 s-u-n。"),
          example("fish", "/fɪʃ/", [["f", "/f/"], ["i", "/ɪ/"], ["sh", "/ʃ/"]], "fish 有三个音，结尾的 /ʃ/ 由双字母 sh 对应。"),
          example("map", "/mæp/", [["m", "/m/"], ["a", "/æ/"], ["p", "/p/"]], "首辅音 /m/ 闭唇出鼻音，接短 /æ/ 与爆破音 /p/。"),
        ],
        blendDemo: example("hat", "/hæt/", [["h", "/h/"], ["a", "/æ/"], ["t", "/t/"]], "把 /h/、/æ/、/t/ 顺着连起来，平滑读成完整的 hat。"),
        canSkip: true,
      }),
    ],
  },
  {
    id: "stage-1",
    displayCode: "01",
    title: "Stage 1 · 短元音：读准常见短词",
    description: "从 5 个闭音节短元音和单辅音起步，掌握 CVC 拼读与韵脚词族替换。",
    isCore: true,
    tutorials: [
      tutorial({
        id: "short-a-cvc",
        title: "短 a：CVC 拼读与 -at、-an、-ap 词族",
        mode: "看字母拼读",
        summary: "掌握短 a 的开大口发音 /æ/，练习首音替换快速拼读押韵词族。",
        explanation: "CVC 指辅音-元音-辅音短词。/æ/ 口型要大，舌尖抵下齿。掌握 -at、-an 等固定韵脚后，可以通过替换首辅音练习同族词。",
        targetSound: { ipa: "/æ/", word: "sat" },
        examples: [
          example("sat", "/sæt/", [["s", "/s/"], ["a", "/æ/"], ["t", "/t/"]], "三个字母各对应一个音，从左至右合读。"),
          example("man", "/mæn/", [["m", "/m/"], ["an", "/æn/"]], "-an 词族常见词，只替换首辅音为 /m/。"),
          example("map", "/mæp/", [["m", "/m/"], ["ap", "/æp/"]], "-ap 词族，首音换为 /m/，尾音闭唇 /p/。"),
        ],
        blendDemo: example("sat", "/sæt/", [["s", "/s/"], ["a", "/æ/"], ["t", "/t/"]], "由慢到快连读 /s/—/æ/—/t/。"),
      }),
      tutorial({
        id: "short-i-cvc",
        title: "短 i：CVC 拼读与 -it、-in、-ip 词族",
        mode: "看字母拼读",
        summary: "在闭音节短词中辨认短促放松的 /ɪ/，练习常见 -it、-in 词族。",
        explanation: "短 i 常见于 sit、pin 这类词。发音短促、口型放松，介于 /iː/ 与 /e/ 之间。固定韵脚后替换首音，可以大幅提高识词速度。",
        targetSound: { ipa: "/ɪ/", word: "sit" },
        examples: [
          example("sit", "/sɪt/", [["s", "/s/"], ["it", "/ɪt/"]], "首音 /s/ 加 -it 韵脚。"),
          example("pin", "/pɪn/", [["p", "/p/"], ["in", "/ɪn/"]], "首音 /p/ 加 -in 韵脚。"),
          example("lip", "/lɪp/", [["l", "/l/"], ["ip", "/ɪp/"]], "把 -ip 当作韵脚整体识别，再确认首音 /l/。"),
        ],
      }),
      tutorial({
        id: "short-o-cvc",
        title: "短 o：CVC 拼读与 -ot、-op、-og 词族",
        mode: "看字母拼读",
        summary: "认识短元音 o，对比 -ot、-op、-og 韵脚的词尾变化。",
        explanation: "英式英语中短 o 读短促圆唇的 /ɒ/（美式常略微扁平偏向 /ɑː/）。在 hot、top 这类闭音节词中，元音保持短促。",
        targetSound: { ipa: "/ɒ/", word: "hot" },
        examples: [
          example("hot", "/hɒt/", [["h", "/h/"], ["ot", "/ɒt/"]], "首音 /h/ 加 -ot 韵脚。"),
          example("top", "/tɒp/", [["t", "/t/"], ["op", "/ɒp/"]], "短 o 相同，词尾换为闭唇爆破音 /p/。"),
          example("dog", "/dɒɡ/", [["d", "/d/"], ["og", "/ɒɡ/"]], "-og 词族，词尾保持浊音 /ɡ/。"),
        ],
      }),
      tutorial({
        id: "short-e-cvc",
        title: "短 e：CVC 拼读与 -et、-en、-ed 词族",
        mode: "看字母拼读",
        summary: "对比 /e/ 与其他短元音口型，练习 -et、-en 常见押韵短词。",
        explanation: "短 e 读 /e/，口型比 /æ/ 小，嘴角自然向两边放松展开。在 bed、pet、ten 中中间元音都保持稳定短促。",
        targetSound: { ipa: "/e/", word: "bed" },
        examples: [
          example("bed", "/bed/", [["b", "/b/"], ["e", "/e/"], ["d", "/d/"]], "e 在闭音节中读短 /e/。"),
          example("pet", "/pet/", [["p", "/p/"], ["et", "/et/"]], "首音 /p/ 加 -et 韵脚。"),
          example("ten", "/ten/", [["t", "/t/"], ["en", "/en/"]], "-en 词族高频词，舌尖顶齿龈出鼻音 /n/。"),
        ],
      }),
      tutorial({
        id: "short-u-cvc",
        title: "短 u：CVC 拼读与 -ut、-un、-ug 词族",
        mode: "看字母拼读",
        summary: "稳定读出口腔中央放松的短元音 /ʌ/，结合词族巩固拼读。",
        explanation: "短 u 常见于 sun、cup 这类闭音节短词。口型放松微张，发音在口腔中部短促有力，不要读成字母 U 的名称 /juː/。",
        targetSound: { ipa: "/ʌ/", word: "sun" },
        examples: [
          example("sun", "/sʌn/", [["s", "/s/"], ["un", "/ʌn/"]], "首音 /s/ 加 -un 韵脚。"),
          example("cup", "/kʌp/", [["c", "/k/"], ["up", "/ʌp/"]], "c 在 u 前读 /k/，连接 -up 韵脚。"),
          example("bug", "/bʌɡ/", [["b", "/b/"], ["ug", "/ʌɡ/"]], "-ug 词族，尾音舌根闭锁释放 /ɡ/。"),
        ],
      }),
      tutorial({
        id: "consonants-and-ck",
        title: "基础辅音总览与词尾 -ck 规则",
        mode: "读写结合",
        summary: "掌握单辅音清晰发音要点，理解短元音后结尾 /k/ 写作 ck 的高频模式。",
        explanation: "读辅音时要干净利落，避免在尾部拖出额外的 /ə/（如不要把 /b/ 念成“玻”）。短元音紧跟单音素 /k/ 结尾时，英语正字法高频使用 ck 拼写。",
        targetSound: { ipa: "/k/", word: "duck" },
        practiceTargets: [
          { kind: "spelling", spelling: "ck", required: true },
          { kind: "consonant-sound", required: true },
        ],
        examples: [
          example("duck", "/dʌk/", [["d", "/d/"], ["u", "/ʌ/"], ["ck", "/k/"]], "短元音 /ʌ/ 之后，词尾 /k/ 写作双字母 ck。"),
          example("big", "/bɪɡ/", [["b", "/b/"], ["i", "/ɪ/"], ["g", "/ɡ/"]], "双唇紧闭后短促爆破出 /b/，不带多余拖音。"),
          example("van", "/væn/", [["v", "/v/"], ["a", "/æ/"], ["n", "/n/"]], "上齿轻触下唇发振动摩擦音 /v/，与双唇音 /w/ 严格区分。"),
        ],
      }),
    ],
  },
  {
    id: "stage-2",
    displayCode: "02",
    title: "Stage 2 · 辅音组合：分清单音与连缀",
    description: "分清“两字一音”（Digraphs）与“两字两音”（Blends），攻克辅音拼读卡点。",
    isCore: true,
    tutorials: [
      tutorial({
        id: "consonant-digraphs",
        title: "辅音二合字母：sh、ch、th、ng",
        mode: "看字母拼读",
        summary: "两个辅音字母组合在一起表示一个全新的单辅音音素。",
        explanation: "二合字母（Digraph）不是两个音连续读，而是一个独立声音。sh 读摩擦音 /ʃ/，ch 读破擦音 /tʃ/，th 分清音 /θ/ 与浊音 /ð/，ng 在词尾表鼻音 /ŋ/。",
        targetSound: { ipa: "/ʃ/", word: "ship" },
        examples: [
          example("ship", "/ʃɪp/", [["sh", "/ʃ/"], ["i", "/ɪ/"], ["p", "/p/"]], "sh 两个字母合起来表示一个单音 /ʃ/。"),
          example("chip", "/tʃɪp/", [["ch", "/tʃ/"], ["i", "/ɪ/"], ["p", "/p/"]], "ch 是先阻塞再摩擦释放的一个破擦音 /tʃ/。"),
          example("thin", "/θɪn/", [["th", "/θ/"], ["i", "/ɪ/"], ["n", "/n/"]], "thin 的 th 舌尖在上下齿间，声带不振动。"),
        ],
      }),
      tutorial({
        id: "initial-l-blends",
        title: "词首 L 辅音连缀：bl、cl、fl、gl、pl、sl",
        mode: "看字母拼读",
        summary: "每个辅音都保留自己的发音，两个声音紧密贴合滑入后面的元音。",
        explanation: "辅音连缀（Blend）不是新声音。bl 中的 /b/ 和 /l/ 都要听见，发音时快速从前一个辅音滑动到 /l/，中间绝对不要插入多余的元音。",
        targetSound: { ipa: "/bl/", word: "black" },
        examples: [
          example("black", "/blæk/", [["bl", "/bl/"], ["a", "/æ/"], ["ck", "/k/"]], "b、l 各自发音并平滑连缀，随后接短 a 与 ck。"),
          example("clap", "/klæp/", [["cl", "/kl/"], ["a", "/æ/"], ["p", "/p/"]], "从舌根爆破 /k/ 迅速滑入舌尖音 /l/。"),
          example("flag", "/flæɡ/", [["fl", "/fl/"], ["a", "/æ/"], ["g", "/ɡ/"]], "上齿唇音 /f/ 直接滑动到边音 /l/。"),
        ],
      }),
      tutorial({
        id: "initial-r-blends",
        title: "词首 R 辅音连缀：br、cr、dr、fr、gr、tr",
        mode: "看字母拼读",
        summary: "把词首辅音与 /r/ 快速接合，舌尖向硬腭卷起不触碰口腔。",
        explanation: "br、gr、tr 中的两个辅音都能听见。英语 /r/ 发音时舌尖后缩隆起，不触碰齿龈；先轻短发出首辅音，紧接着顺畅带出 /r/。",
        targetSound: { ipa: "/gr/", word: "grin" },
        examples: [
          example("frog", "/frɒɡ/", [["fr", "/fr/"], ["o", "/ɒ/"], ["g", "/ɡ/"]], "f 与 r 连续出现，各自清晰发音。"),
          example("grin", "/ɡrɪn/", [["gr", "/ɡr/"], ["i", "/ɪ/"], ["n", "/n/"]], "从浊辅音 /ɡ/ 平滑进入 /r/ 和短 i。"),
          example("tree", "/triː/", [["tr", "/tr/"], ["ee", "/iː/"]], "辅音连缀 tr 后面顺畅连接长元音 /iː/。"),
        ],
      }),
      tutorial({
        id: "initial-s-and-other-blends",
        title: "词首 S 连缀与特殊连缀：sp、st、sk、sw、qu、tw",
        mode: "看字母拼读",
        summary: "读清气流音 /s/ 后直接启动辅音，避免在词首增加多余元音。",
        explanation: "读 stop 时直接从 /s/ 开始，不要在前面加音读成“额-stop”。qu 通常代表 /kw/ 两个辅音的连缀，按双辅音处理即可。",
        targetSound: { ipa: "/st/", word: "stop" },
        examples: [
          example("stop", "/stɒp/", [["st", "/st/"], ["o", "/ɒ/"], ["p", "/p/"]], "起始的 s、t 各自发音，连续滑出。"),
          example("swim", "/swɪm/", [["sw", "/sw/"], ["i", "/ɪ/"], ["m", "/m/"]], "圆唇滑音 /w/ 紧随摩擦音 /s/。"),
          example("quit", "/kwɪt/", [["qu", "/kw/"], ["i", "/ɪ/"], ["t", "/t/"]], "qu 对应 /kw/ 辅音连缀，随后接短 i。"),
        ],
      }),
      tutorial({
        id: "final-clusters-and-triple-blends",
        title: "词尾连缀与三辅音连缀：-nd、-mp 与 scr-、spl-、str-",
        mode: "看字母拼读",
        summary: "读清词尾辅音群防止吞音，并掌握三辅音连缀的顺畅过渡。",
        explanation: "词尾辅音群（如 hand 中的 nd）容易被母语习惯吞掉，必须逐音清晰收尾。三辅音连缀可看作 s + 已熟悉的连缀（s + tr = str），逐步减少停顿。",
        targetSound: { ipa: "/nd/", word: "hand" },
        examples: [
          example("hand", "/hænd/", [["h", "/h/"], ["a", "/æ/"], ["nd", "/nd/"]], "元音后的 n 与 d 两个声音都要清晰交代。"),
          example("lamp", "/læmp/", [["l", "/l/"], ["a", "/æ/"], ["mp", "/mp/"]], "闭唇鼻音 /m/ 与清爆破音 /p/ 连缀收尾。"),
          example("strap", "/stræp/", [["str", "/str/"], ["a", "/æ/"], ["p", "/p/"]], "词首依次含 /s/、/t/、/r/ 三个连续辅音。"),
        ],
      }),
    ],
  },
  {
    id: "stage-3",
    displayCode: "03",
    title: "Stage 3 · 长元音：积累常见拼写组合",
    description: "从 Magic E 规则掌握开音节，再系统建立五大长元音的拼写全景图。",
    isCore: true,
    tutorials: [
      tutorial({
        id: "silent-magic-e",
        title: "Magic E 规则：无声词尾 -e 唤醒长元音",
        mode: "看字母拼读",
        summary: "词尾不发音的 e 让前面的元音字母发出自己的字母名称音（长元音）。",
        explanation: "在 a_e、i_e、o_e、u_e 模式中，词尾 e 保持静音，但改变了前面元音的发音。对比 cap -> cape, hop -> hope，长元音就是字母本身的读音。",
        targetSound: { ipa: "/eɪ/", word: "make" },
        examples: [
          example("make", "/meɪk/", [["m", "/m/"], ["a_e", "/eɪ/"], ["k", "/k/"]], "a_e 隔着辅音合起来表示长音 /eɪ/，末尾 e 不发音。"),
          example("time", "/taɪm/", [["t", "/t/"], ["i_e", "/aɪ/"], ["m", "/m/"]], "i_e 模式让中间元音读出字母名称 /aɪ/。"),
          example("home", "/həʊm/", [["h", "/h/"], ["o_e", "/əʊ/"], ["m", "/m/"]], "o_e 模式让元音读出长音 /əʊ/（美式 /oʊ/）。"),
        ],
        note: "Magic E 规律性极强；遇到少数高频历史词（如 have、come）需结合词典特殊标记。",
      }),
      tutorial({
        id: "long-a-spellings",
        title: "长 A /eɪ/ 拼写体系：a_e、ai、ay",
        mode: "听音拆分与拼写",
        summary: "同一个声音 /eɪ/ 在词的不同位置拥有稳定的拼写偏好。",
        explanation: "听见长音 /eɪ/ 时：词尾常用 ay（如 day、play）；词中常用 ai（如 rain、wait）或分离双字母 a_e（如 cake、make）。位置是选择拼写的核心线索。",
        targetSound: { ipa: "/eɪ/", word: "rain" },
        examples: [
          example("cake", "/keɪk/", [["c", "/k/"], ["a_e", "/eɪ/"], ["k", "/k/"]], "词中出现长 A，配合词尾无声 e 构成 a_e。"),
          example("rain", "/reɪn/", [["r", "/r/"], ["ai", "/eɪ/"], ["n", "/n/"]], "词中长 A 常使用元音组合 ai。"),
          example("day", "/deɪ/", [["d", "/d/"], ["ay", "/eɪ/"]], "词尾长 A 几乎统一采用 ay 拼写。"),
        ],
      }),
      tutorial({
        id: "long-e-spellings",
        title: "长 E /iː/ 拼写体系：ee、ea、e_e",
        mode: "听音拆分与拼写",
        summary: "掌握 ee 与 ea 的长音 /iː/，注意 ea 在部分常见词中的多音现象。",
        explanation: "ee 在任何位置都极稳定地发长元音 /iː/；ea 也普遍表示 /iː/，但在少数词（如 head、bread）中读短 /e/。分离双字母 e_e 见于 these。",
        targetSound: { ipa: "/iː/", word: "see" },
        examples: [
          example("see", "/siː/", [["s", "/s/"], ["ee", "/iː/"]], "ee 两个字母极为稳定地表示 /iː/。"),
          example("team", "/tiːm/", [["t", "/t/"], ["ea", "/iː/"], ["m", "/m/"]], "ea 在词中常读长元音 /iː/。"),
          example("these", "/ðiːz/", [["th", "/ð/"], ["e_e", "/iː/"], ["s", "/z/"]], "e_e 分离双字母模式，末尾 e 促使前面读 /iː/。"),
        ],
      }),
      tutorial({
        id: "long-i-spellings",
        title: "长 I /aɪ/ 拼写体系：i_e、igh、-y、ie",
        mode: "听音拆分与拼写",
        summary: "对比词尾 -y、词中 igh 与 i_e，形成长 I 声音拼写映射图。",
        explanation: "短单音节词词尾常写成 y（如 fly、my）；词中常写成 i_e（如 time）或 igh（如 night、light）；ie 在词尾也见于 pie、tie。",
        targetSound: { ipa: "/aɪ/", word: "night" },
        examples: [
          example("time", "/taɪm/", [["t", "/t/"], ["i_e", "/aɪ/"], ["m", "/m/"]], "i_e 分离双字母模式表示长音 /aɪ/。"),
          example("night", "/naɪt/", [["n", "/n/"], ["igh", "/aɪ/"], ["t", "/t/"]], "igh 三合字素整体对应一个长元音 /aɪ/。"),
          example("fly", "/flaɪ/", [["fl", "/fl/"], ["y", "/aɪ/"]], "单音节词词尾 y 充当元音读 /aɪ/。"),
        ],
      }),
      tutorial({
        id: "long-o-spellings",
        title: "长 O /əʊ/ 拼写体系：o_e、oa、ow",
        mode: "听音拆分与拼写",
        summary: "区分词中常见 oa、词尾常见 ow 与相对开音节 o_e。",
        explanation: "英式 /əʊ/（美式 /oʊ/）在词中多用 oa（如 boat、road）或 o_e（如 home）；在词尾则高频使用 ow（如 snow、grow）。注意 ow 也可能发双元音 /aʊ/。",
        targetSound: { ipa: "/əʊ/", word: "home" },
        examples: [
          example("home", "/həʊm/", [["h", "/h/"], ["o_e", "/əʊ/"], ["m", "/m/"]], "o_e 形成长元音模式。"),
          example("road", "/rəʊd/", [["r", "/r/"], ["oa", "/əʊ/"], ["d", "/d/"]], "oa 两个字母在词中表示长元音。"),
          example("snow", "/snəʊ/", [["sn", "/sn/"], ["ow", "/əʊ/"]], "词尾 ow 在 snow 中表示长音 /əʊ/。"),
        ],
      }),
      tutorial({
        id: "long-u-spellings",
        title: "长 U 两种读音：/juː/ 与 /uː/（u_e、oo、ue、ew）",
        mode: "听音拆分与拼写",
        summary: "辨析长 U 带滑音的 /juː/ 与纯长音 /uː/ 的对应字母拼写。",
        explanation: "长 U 有两种常见变体：带滑音的 /juː/（如 cube, new, cue）和不带滑音的纯长音 /uː/（如 moon, blue, flute）。在不同辅音环境和英美口音中略有差别。",
        targetSound: { ipa: "/juː/", word: "cube" },
        examples: [
          example("cube", "/kjuːb/", [["c", "/k/"], ["u_e", "/juː/"], ["b", "/b/"]], "u_e 呈现带 /j/ 起始滑音的长 U。"),
          example("moon", "/muːn/", [["m", "/m/"], ["oo", "/uː/"], ["n", "/n/"]], "oo 呈现纯长元音 /uː/。"),
          example("blue", "/bluː/", [["bl", "/bl/"], ["ue", "/uː/"]], "词尾 ue 读纯长元音 /uː/。"),
        ],
        note: "在 /t/、/d/、/n/ 等辅音后，美式英语普遍倾向于省略 /j/ 滑音（如 new 读 /nuː/）。",
      }),
    ],
  },
  {
    id: "stage-4",
    displayCode: "04",
    title: "Stage 4 · 特殊元音：R 控制与双元音",
    description: "攻克 Bossy R 带来的特殊元音音变，以及口型发生滑动的双元音体系。",
    isCore: true,
    tutorials: [
      tutorial({
        id: "r-controlled-ar-or",
        title: "R 控制元音 (1)：ar 与 or",
        mode: "看字母拼读",
        summary: "元音字母被 r“绑架”，ar 发长音 /ɑː/，or 发长音 /ɔː/。",
        explanation: "当元音字母紧邻 r 时，短元音特性消失。ar 读深沉开阔的 /ɑː/（如 car, star），or 读后圆唇长音 /ɔː/（如 short, fork）。在美式中带明显卷舌。",
        targetSound: { ipa: "/ɑː/", word: "car" },
        examples: [
          example("car", "/kɑː/", [["c", "/k/"], ["ar", "/ɑː/"]], "ar 在词尾形成长元音，英式不单独念 r 尾音。"),
          example("star", "/stɑː/", [["st", "/st/"], ["ar", "/ɑː/"]], "辅音连缀 st 后接开阔长元音 ar。"),
          example("short", "/ʃɔːt/", [["sh", "/ʃ/"], ["or", "/ɔː/"], ["t", "/t/"]], "or 形成长圆唇元音 /ɔː/。"),
        ],
        note: "本课例词以英式标准注音为基础；在美式英语中 r 控制元音通常伴随明显的卷舌色彩。",
      }),
      tutorial({
        id: "r-controlled-er-ir-ur",
        title: "R 控制元音 (2)：er、ir、ur 的统合读音 /ɜː/",
        mode: "看字母拼读",
        summary: "er、ir、ur 在重读音节中拥有完全相同的央长元音读音 /ɜː/。",
        explanation: "在重读音节中，er、ir、ur 是一组“三姐妹”，通常读完全一样的中央长元音 /ɜː/（美式卷舌 /ɜːr/）。拼写上需按词汇积累固定字母。",
        targetSound: { ipa: "/ɜː/", word: "bird" },
        examples: [
          example("bird", "/bɜːd/", [["b", "/b/"], ["ir", "/ɜː/"], ["d", "/d/"]], "ir 读中央长元音 /ɜː/。"),
          example("turn", "/tɜːn/", [["t", "/t/"], ["ur", "/ɜː/"], ["n", "/n/"]], "ur 发音与 bird 中的 ir 音完全一致。"),
          example("burn", "/bɜːn/", [["b", "/b/"], ["ur", "/ɜː/"], ["n", "/n/"]], "读中央音时口型自然放松微张，舌身平放。"),
        ],
      }),
      tutorial({
        id: "diphthongs-oi-oy-ou-ow",
        title: "双元音滑动：oi/oy 与 ou/ow",
        mode: "看字母拼读",
        summary: "发音时舌位和口型在同一个音节内从前一个元音滑向后一个元音。",
        explanation: "双元音（Diphthongs）是一个连续滑动的整体，切勿拆成两个独立音节。oi 常在词中（coin），oy 常在词尾（boy）；ou 常在词中（shout），ow 在词尾（cow）。",
        targetSound: { ipa: "/ɔɪ/", word: "coin" },
        examples: [
          example("coin", "/kɔɪn/", [["c", "/k/"], ["oi", "/ɔɪ/"], ["n", "/n/"]], "oi 在词中由圆唇滑向扁唇 /ɔɪ/。"),
          example("shout", "/ʃaʊt/", [["sh", "/ʃ/"], ["ou", "/aʊ/"], ["t", "/t/"]], "ou 在词中由开大口滑向合唇 /aʊ/。"),
          example("cow", "/kaʊ/", [["c", "/k/"], ["ow", "/aʊ/"]], "词尾 ow 在 cow 中读双元音 /aʊ/。"),
        ],
      }),
      tutorial({
        id: "special-vowels-complex-teams",
        title: "特殊与较复杂元音组合：短 oo、ear、air、ure",
        mode: "看字母拼读",
        summary: "掌握书本短音 oo，以及带集中滑音的复合多字母拼写。",
        explanation: "oo 除了长音 /uː/，在 book/foot 等词中发短松音 /ʊ/。ear、air、ure 属于相对复杂的复合字素，分别对应 /ɪə/、/eə/、/jʊə/，现代口音中各有变体。",
        targetSound: { ipa: "/ɪə/", word: "near" },
        examples: [
          example("near", "/nɪə/", [["n", "/n/"], ["ear", "/ɪə/"]], "ear 在 near 中由前高元音滑向央元音。"),
          example("chair", "/tʃeə/", [["ch", "/tʃ/"], ["air", "/eə/"]], "air 在 chair 中表示前开滑动元音。"),
          example("pure", "/pjʊə/", [["p", "/p/"], ["ure", "/jʊə/"]], "ure 在标准英音中包含 /jʊə/，现代美音常简化。"),
        ],
        note: "现代英美口音中，/ɪə/、/eə/、/ʊə/ 的实际读法因地区、年龄有较大合并趋势。",
      }),
    ],
  },
  {
    id: "stage-5",
    displayCode: "05",
    title: "Stage 5 · 长词拼读：切分、弱读与例外",
    description: "迈向真实多音节词阅读，掌握软硬音、音节切块与弱读 Schwa 核心规律。",
    isCore: true,
    tutorials: [
      tutorial({
        id: "hard-and-soft-c-g",
        title: "软硬音规则：字母 c 与 g 在 e、i、y 前的软化",
        mode: "读写结合",
        summary: "c/g 在 a、o、u 前读硬音，在 e、i、y 前通常软化为 /s/ 与 /dʒ/。",
        explanation: "比较 cat (/k/) 与 city (/s/)、game (/ɡ/) 与 gem (/dʒ/)。后面的元音字母是软化的强信号。但注意英语存在少数例外（如 get、girl 仍读硬音）。",
        targetSound: { ipa: "/s/", word: "city" },
        examples: [
          example("cat", "/kæt/", [["c", "/k/"], ["a", "/æ/"], ["t", "/t/"]], "c 在 a 前读硬音 /k/。"),
          example("city", "/ˈsɪti/", [["c", "/s/"], ["i", "/ɪ/"], ["t", "/t/"], ["y", "/i/"]], "c 在 i 前软化读摩擦音 /s/。"),
          example("gem", "/dʒem/", [["g", "/dʒ/"], ["e", "/e/"], ["m", "/m/"]], "g 在 e 前软化读破擦音 /dʒ/。"),
        ],
        note: "软硬音是高频概率规律而非数学定理，遇到新词结合词典确认。",
      }),
      tutorial({
        id: "letter-y-multirole",
        title: "字母 y 的多重角色：辅音音素与多种元音拼写",
        mode: "读写结合",
        summary: "词首 y 是辅音 /j/；词尾 y 在单音节读 /aɪ/，在双/多音节读短 /i/。",
        explanation: "y 是英语中极具特色的“两面派”。在词首作辅音（yes, yet）；单音节词尾充当元音读 /aɪ/（fly, my）；在多音节词尾通常读短元音 /i/（happy, baby）。",
        targetSound: { ipa: "/j/", word: "yes" },
        examples: [
          example("yes", "/jes/", [["y", "/j/"], ["e", "/e/"], ["s", "/s/"]], "词首 y 充当辅音音素 /j/。"),
          example("fly", "/flaɪ/", [["fl", "/fl/"], ["y", "/aɪ/"]], "单音节词词尾 y 充当元音读长音 /aɪ/。"),
          example("happy", "/ˈhæpi/", [["h", "/h/"], ["a", "/æ/"], ["pp", "/p/"], ["y", "/i/"]], "多音节词词尾 y 读短元音 /i/。"),
        ],
      }),
      tutorial({
        id: "syllable-division",
        title: "音节切分规则：多音节词的分块拼读策略",
        mode: "读写结合",
        summary: "长词不要逐字母硬拼，先找元音核心，按音节切块后再自然拼合。",
        explanation: "一个单词有几个发音的元音，就有几个音节。识别常见音节块（如闭音节 sun-set, nap-kin）和词缀，逐块拼读后再连成整词，先读准各块，再合读整词。",
        targetSound: { ipa: "/ʌ/", word: "sunset" },
        examples: [
          example("sunset", "/ˈsʌnset/", [["sun", "/sʌn/"], ["set", "/set/"]], "切分成两个熟悉的 CVC 音节块：sun 和 set。"),
          example("napkin", "/ˈnæpkɪn/", [["nap", "/næp/"], ["kin", "/kɪn/"]], "辅音连缀处断开：nap 和 kin，各自应用短元音。"),
          example("fantastic", "/fænˈtæstɪk/", [["fan", "/fæn/"], ["tas", "/tæs/"], ["tic", "/tɪk/"]], "三音节词按 fan-tas-tic 分段，平滑合读。"),
        ],
      }),
      tutorial({
        id: "schwa-and-unstressed",
        title: "弱读音 Schwa /ə/ 与非重读音节的元音弱化",
        mode: "读写结合",
        summary: "英语多音节词的非重读音节中，几乎所有元音都会弱化为极轻短的 /ə/。",
        explanation: "Schwa /ə/ 是英语中使用频率最高的声音。它出现在非重读音节中，嘴唇舌头完全放松，声音极短极轻。理解弱读是告别中式硬拼、听懂真实现代英语的关键。",
        targetSound: { ipa: "/ə/", word: "about" },
        examples: [
          example("about", "/əˈbaʊt/", [["a", "/ə/"], ["b", "/b/"], ["ou", "/aʊ/"], ["t", "/t/"]], "首音节非重读，字母 a 弱化为含糊的 /ə/。"),
          example("father", "/ˈfɑːðə/", [["f", "/f/"], ["a", "/ɑː/"], ["th", "/ð/"], ["er", "/ə/"]], "非重读词尾 er 在英式英语中弱化为 /ə/。"),
          example("lemon", "/ˈlemən/", [["l", "/l/"], ["e", "/e/"], ["m", "/m/"], ["o", "/ə/"], ["n", "/n/"]], "第二个音节非重读，字母 o 弱化为 /ə/。"),
        ],
      }),
      tutorial({
        id: "common-exceptions-and-sight-words",
        title: "常见例外与常见高频词（Sight Words）",
        mode: "读写结合",
        summary: "积累 one、said、have 等常见例外，记住它们与常规拼读不同的部分。",
        explanation: "英语保留了大量古英语和外来语的历史拼写。像 one、said、have 属于不可用常规拼读生套的词。先读出符合规则的部分，把特殊点单独标记并借助录音记忆。",
        targetSound: { ipa: "/wʌ/", word: "one" },
        examples: [
          example("one", "/wʌn/", [["o", "/wʌ/"], ["n", "/n/"], ["e", "不发音"]], "开头发 /wʌ/，属于需要整体记忆的历史特殊拼写。"),
          example("said", "/sed/", [["s", "/s/"], ["ai", "/e/"], ["d", "/d/"]], "ai 没有读 /eɪ/，而是读短音 /e/。"),
          example("have", "/hæv/", [["h", "/h/"], ["a", "/æ/"], ["v", "/v/"], ["e", "不发音"]], "末尾有 e 但 a 仍然保持短音 /æ/。"),
        ],
        note: "遇到不能可靠推断的新词，结合词典和录音确认读音。",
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
