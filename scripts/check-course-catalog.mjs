import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
function load(name) {
  const file = new URL(`src/pages/${name}.ts`, root);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const sandbox = { exports: {} };
  vm.runInNewContext(outputText, sandbox, { filename: fileURLToPath(file) });
  return sandbox.exports;
}
const morphology = load("morphology-lessons");
const phonics = load("phonics-lessons").phonicsStages.flatMap(stage => stage.tutorials);
const symbols = load("phonetic-symbols").phoneticChartSymbols;
const questions = JSON.parse(readFileSync(new URL("data/morphology-practice.json", root), "utf8"));
const morphologyLessons = morphology.morphologyTutorials.map(lesson => ({
  id: lesson.id, title: lesson.title,
  cards: lesson.kind !== "morpheme" ? [] : (questions[lesson.id] ?? []).map(([key, prompt, answer, ...distractors]) => ({
    id: `morphology/${lesson.id}/${key}`, title: lesson.title, prompt, answer,
    options: [answer, ...distractors], study_hint: lesson.definition, explanation: `${lesson.definition}\n${lesson.note}`,
    examples: lesson.examples.map(example => `${example.parts.map(part => part.text).join(" + ")} → ${example.result}：${example.meaning}`),
  })),
}));
for (const lesson of morphology.morphologyTutorials) {
  if (lesson.kind === "morpheme" && !questions[lesson.id]?.length) throw new Error(`Missing applied question: ${lesson.id}`);
}
const soundPool = sound => /[æʌɒʊəiɑɔuɜeɪa]/.test(sound) ? "vowel-sounds" : "consonant-sounds";
function matchesPracticeTarget(part, target) {
  if (target.kind === "spelling") return part.spelling === target.spelling;
  if (target.kind === "consonant-sound") return soundPool(part.sound) === "consonant-sounds";
  throw new Error(`Unknown phonics practice target: ${target.kind}`);
}
function targetPart(lesson, example) {
  if (lesson.practiceTargets) {
    for (const [targetIndex, target] of lesson.practiceTargets.entries()) {
      const part = example.parts.find(candidate => matchesPracticeTarget(candidate, target));
      if (part) return { part, targetIndex };
    }
    return undefined;
  }
  const part = lesson.id === "hard-and-soft-c-g"
    ? example.parts.find(part => /^[cg]$/.test(part.spelling))
    : lesson.id === "letter-y-multirole"
      ? example.parts.find(part => part.spelling === "y")
      : example.parts.find(part => part.sound === lesson.targetSound.ipa)
        ?? (/blends|clusters|digraphs/.test(lesson.id) ? example.parts.find(part => part.spelling.length > 1 && !/[aeiouy]/i.test(part.spelling)) : undefined)
        ?? example.parts.find(part => part.spelling.length > 1 && /[aeiouy]/i.test(part.spelling))
        ?? example.parts.find(part => part.spelling.length > 1)
        ?? example.parts.find(part => /[aeiouy]/i.test(part.spelling)) ?? example.parts[0];
  return part ? { part } : undefined;
}
const phonicsLessons = phonics.map(lesson => {
  const seen = new Set();
  const coveredPracticeTargets = new Set();
  const cards = lesson.canSkip ? [] : lesson.examples.flatMap(example => {
    const selected = targetPart(lesson, example);
    if (!selected) return [];
    const { part, targetIndex } = selected;
    const key = `${part.spelling}:${part.sound}`;
    if (seen.has(key)) return [];
    seen.add(key);
    if (targetIndex !== undefined) coveredPracticeTargets.add(targetIndex);
    return [{ id: `phonics/${lesson.id}/${encodeURIComponent(key)}`, title: `${part.spelling} → ${part.sound}`,
      prompt: `在单词 ${example.word} 中，拼写 ${part.spelling} 表示哪个音？`, answer: part.sound, pool: soundPool(part.sound),
      study_hint: lesson.summary, explanation: `${example.meaning}\n${lesson.explanation}${lesson.note ? `\n${lesson.note}` : ""}`,
      examples: lesson.examples.map(item => `${item.word} ${item.ipa}：${item.meaning}`) }];
  });
  for (const [targetIndex, target] of (lesson.practiceTargets ?? []).entries()) {
    if (target.required && !coveredPracticeTargets.has(targetIndex)) {
      throw new Error(`Phonics lesson ${lesson.id} has no card for required practice target: ${JSON.stringify(target)}`);
    }
  }
  if (lesson.id === "syllable-division") return { id: lesson.id, title: lesson.title, cards: [{
    id: "phonics/syllable-division/closed-syllables", title: "闭音节长词的分块拼读",
    prompt: "sunset 由 sun（太阳）和 set（落下）组合。先分块再拼读，哪种切分最合适？",
    answer: "sun + set", options: ["sun + set", "s + unset", "su + nset", "suns + et"],
    study_hint: lesson.summary, explanation: lesson.explanation, examples: lesson.examples.map(example => `${example.parts.map(part => part.spelling).join(" + ")} → ${example.word} ${example.ipa}`),
  }] };
  return { id: lesson.id, title: lesson.title, cards };
});
const chartLessons = [{ id: "chart", title: "DJ 音标图表", cards: symbols.map(entry => ({
  id: `phonetic-chart/chart/symbol-${encodeURIComponent(entry.symbol)}`, title: `${entry.symbol} 的发音与拼写`,
  prompt: `根据音标图表，在例词 ${entry.example.word} 中，拼写 ${entry.example.spelling} 对应哪个音标？`,
  answer: entry.symbol, pool: soundPool(entry.symbol), study_hint: entry.tip, explanation: entry.tip,
  examples: [`${entry.example.word} ${entry.example.ipa}，${entry.example.spelling} → ${entry.symbol}`],
})) }];
const catalog = [
  { id: "morphology", title: "构词法", lessons: morphologyLessons },
  { id: "phonics", title: "自然拼读", lessons: phonicsLessons },
  { id: "phonetic-chart", title: "DJ 音标图表", lessons: chartLessons },
];
const cards = catalog.flatMap(course => course.lessons.flatMap(lesson => lesson.cards));
const pools = new Map();
for (const card of cards.filter(card => card.pool)) pools.set(card.pool, [...new Set([...(pools.get(card.pool) ?? []), card.answer])]);
const ids = new Set();
for (const card of cards) {
  if (!card.options) {
    const pool = pools.get(card.pool);
    const start = pool.indexOf(card.answer);
    card.options = [card.answer, ...Array.from({ length: pool.length - 1 }, (_, index) => pool[(start + index + 1) % pool.length]).slice(0, 3)];
  }
  delete card.pool;
  if (ids.has(card.id) || card.options.length < 2 || new Set(card.options).size !== card.options.length || card.options.filter(option => option === card.answer).length !== 1) throw new Error(`Invalid course card: ${card.id}`);
  if (/这段描述对应|说明对应哪个知识点/.test(card.prompt)) throw new Error(`Definition matching is not a practice objective: ${card.id}`);
  ids.add(card.id);
}
const file = new URL("data/course-catalog.json", root);
const expected = `${JSON.stringify(catalog, null, 2)}\n`;
if (process.argv.includes("--write")) writeFileSync(file, expected);
else if (readFileSync(file, "utf8") !== expected) throw new Error("课程知识卡目录已过期，请运行 node scripts/check-course-catalog.mjs --write");
console.log(`Course catalog verified: ${cards.length} applied knowledge cards`);
