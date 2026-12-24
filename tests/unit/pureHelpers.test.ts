import { describe, expect, it } from "vitest";
import { parseWordListInput } from "../../src/lib/wordInput";
import { fmtDate } from "../../src/lib/format";
import { normalizeSense, senseToneFor, splitDictionaryMeanings } from "../../src/lib/senses";
import { PWA_PRACTICE_AUDIO_URL_PATTERN } from "../../src/lib/pwaAudioRoutes";
import { getOfflineCoursePracticeCard } from "../../src/lib/offlineCourseCatalog";
import { subscribeDataMutation, notifyDataMutation } from "../../src/lib/dataEvents";
import type { CoursePracticeCard } from "../../src/types";

describe("parseWordListInput", () => {
  it("splits across whitespace and Chinese/English punctuation, normalizes case and apostrophes, and deduplicates", () => {
    const raw = "  Apple, banana，can’t、co-op; don't；APPLE  123!@#  ";
    expect(parseWordListInput(raw)).toEqual(["apple", "banana", "can't", "co-op", "don't", "123"]);
  });

  it("drops entries that become empty after stripping non-word characters", () => {
    expect(parseWordListInput("   !!! ，；、 *** ")).toEqual([]);
    expect(parseWordListInput("")).toEqual([]);
  });

  it("preserves first-seen order when deduplicating mixed-case duplicates", () => {
    expect(parseWordListInput("Zebra\nalpha\nZEBRA\tBeta\r\nALPHA")).toEqual(["zebra", "alpha", "beta"]);
  });
});

describe("fmtDate", () => {
  it("returns '-' when value is undefined or empty", () => {
    expect(fmtDate()).toBe("-");
    expect(fmtDate("")).toBe("-");
  });

  it("formats ISO timestamps using zh-CN two-digit month/day/hour/minute", () => {
    const iso = "2026-03-09T08:05:00.000Z";
    const expected = new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
    expect(fmtDate(iso)).toBe(expected);
    expect(fmtDate(iso)).toMatch(/\d{2}.*\d{2}.*\d{2}:\d{2}/);
  });
});

describe("senses helpers", () => {
  it("normalizeSense trims, lowercases, and removes Chinese/English punctuation and whitespace", () => {
    expect(normalizeSense("  运行； 奔跑,  Run!  ")).toBe("运行奔跑run");
    expect(normalizeSense("a、b。c？d！e；f，g")).toBe("abcdefg");
    expect(normalizeSense(null)).toBe("");
    expect(normalizeSense(undefined)).toBe("");
    expect(normalizeSense("   ；，。！？ ")).toBe("");
  });

  it("senseToneFor returns deterministic palette tones and undefined for empty/punctuation-only input", () => {
    expect(senseToneFor("")).toBeUndefined();
    expect(senseToneFor("  ；、。 ")).toBeUndefined();
    expect(senseToneFor(null)).toBeUndefined();

    const validTones = new Set(["teal", "gold", "coral", "blue", "purple"]);
    const toneA = senseToneFor("运行；奔跑");
    const toneB = senseToneFor("  运行, 奔跑! ");
    expect(toneA).toBeDefined();
    expect(validTones.has(toneA!)).toBe(true);
    expect(toneA).toBe(toneB);

    // Distinct senses should span multiple palette tones rather than collapsing to one constant.
    const seen = new Set(
      ["运行", "管理", "奔跑", "操作", "河流", "比赛", "持续", "融化", "褪色", "竞选"]
        .map((sense) => senseToneFor(sense)),
    );
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });

  it("splitDictionaryMeanings splits on semicolons, commas, slashes, and pipes while dropping empty segments", () => {
    expect(splitDictionaryMeanings("跑；奔跑、运行, 操作/经营|管理 ; ")).toEqual([
      "跑",
      "奔跑",
      "运行",
      "操作",
      "经营",
      "管理",
    ]);
    expect(splitDictionaryMeanings(null)).toEqual([]);
    expect(splitDictionaryMeanings(" ; / | ")).toEqual([]);
  });
});

describe("PWA_PRACTICE_AUDIO_URL_PATTERN", () => {
  it("matches reading article audio and pronunciation audio routes with optional query strings", () => {
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("https://app.example.com/api/reading/articles/art-123/audio")).toBe(true);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("http://127.0.0.1:5173/api/reading/articles/art_9/audio?v=2")).toBe(true);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("https://app.example.com/api/pronunciation-audio/word-42")).toBe(true);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("http://localhost:5173/api/pronunciation-audio/abc.mp3?sig=1")).toBe(true);
  });

  it("rejects unrelated API endpoints, nested audio subpaths, and non-HTTP schemes", () => {
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("https://app.example.com/api/settings")).toBe(false);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("https://app.example.com/api/reading/articles/art-1/audio/extra")).toBe(false);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("https://app.example.com/api/pronunciation-audio/a/b")).toBe(false);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("ftp://app.example.com/api/pronunciation-audio/abc")).toBe(false);
    expect(PWA_PRACTICE_AUDIO_URL_PATTERN.test("/api/pronunciation-audio/abc")).toBe(false);
  });
});

describe("getOfflineCoursePracticeCard", () => {
  const baseCard: CoursePracticeCard = {
    id: "practice-1",
    card_id: "card-1",
    course_id: "phonics",
    course_title: "自然拼读",
    lesson_id: "lesson-1",
    prompt: "选择长元音组合",
    options: ["rain", "ran"],
    title: "ai 发音",
    study_hint: "注意双元音",
    is_new: true,
  };

  it("returns an OfflineCoursePracticeCard when answer, explanation, and examples are present", () => {
    const hydrated = {
      ...baseCard,
      correct_answer: "rain",
      explanation: "ai 通常发 /eɪ/",
      examples: ["rain", "train"],
    };
    expect(getOfflineCoursePracticeCard(hydrated)).toEqual(hydrated);
  });

  it("returns null when any required offline grading field is missing or malformed", () => {
    expect(getOfflineCoursePracticeCard(baseCard)).toBeNull();
    expect(
      getOfflineCoursePracticeCard({ ...baseCard, correct_answer: "rain", explanation: "ok" } as CoursePracticeCard),
    ).toBeNull();
    expect(
      getOfflineCoursePracticeCard({
        ...baseCard,
        correct_answer: "rain",
        explanation: "ok",
        examples: "not-an-array",
      } as unknown as CoursePracticeCard),
    ).toBeNull();
  });
});

describe("dataEvents", () => {
  it("notifies active subscribers with default 'local' or explicit 'sync' source and supports unsubscribing", () => {
    const receivedA: string[] = [];
    const receivedB: string[] = [];
    const unsubA = subscribeDataMutation((source) => receivedA.push(source));
    const unsubB = subscribeDataMutation((source) => receivedB.push(source));

    try {
      notifyDataMutation();
      notifyDataMutation("sync");
      unsubA();
      notifyDataMutation("local");

      expect(receivedA).toEqual(["local", "sync"]);
      expect(receivedB).toEqual(["local", "sync", "local"]);
    } finally {
      unsubA();
      unsubB();
    }
  });
});
