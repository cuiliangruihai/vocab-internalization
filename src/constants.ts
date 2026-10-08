import type { SkillName } from "./types";

export const skillLabels: Record<SkillName, string> = {
  reading: "阅读识别",
  listening: "听力识别",
  spelling: "拼写输出",
  speaking: "口语输出",
  usage: "使用能力"
};

export const statusLabels: Record<string, string> = {
  new: "未开始",
  reading_mastered: "阅读掌握",
  learning: "学习中",
  unfamiliar: "不熟悉",
  recognized: "已认识",
  familiar: "熟悉",
  mastered: "掌握",
  active: "熟悉",
  internalized: "掌握",
  archived: "已归档"
};

export const typeLabels: Record<string, string> = {
  word: "单词",
  phrase: "短语",
  collocation: "搭配",
  sentence_pattern: "句型"
};
