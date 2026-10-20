# 发音音频来源说明

本文件说明本地发音缓存里每条录音的来源，供溯源和后续替换时查阅。
机器可读的溯源信息保存在 `pronunciation_audio_assets` 表，每条记录都带
`provider`、`speaker`、`source_url`、`license_name`、`license_url` 五个字段。

## 分层原则

音质从高到低依次填充，任何一层的存在都不阻止下一层补位：

1. **真人录音** — Wikimedia Commons、Lingua Libre、Kaikki Wiktionary。带署名与许可信息。
2. **高质量 TTS** — ElevenLabs、Gemini、MiniMax。按字符计费，各有额度上限。
3. **系统语音兜底** — macOS `say`。免费、无限速，音质一般。

已有真人录音的词不会被 AI 语音覆盖。各来源用独立 `provider` 名存储，
因此配额恢复后可以逐条用更好的来源替换较弱的来源，而不影响其他词。

## 各来源的溯源信息

| provider | 条数 | 来源 | 许可 | 署名 |
|---|---|---|---|---|
| `wikimedia_commons` | 11,251 | Commons 文件页 | 逐条记录 | 逐条记录 |
| `minimax_web` | 1,180 | MiniMax 语音合成网页 | [付费服务协议](https://www.minimax.cn/audio/doc/payment-policy.html) | 活力学姐 |
| `elevenlabs` | 860 | [ElevenLabs](https://elevenlabs.io/) | [服务条款](https://elevenlabs.io/terms) | Rachel |
| `macos_say` | 782 | macOS `say` | [Apple 文档](https://support.apple.com/guide/mac-help/speak-text-listen-to-it-mchlp1168/mac) | 系统语音 Eddy |
| `lingua_libre` | 141 | Lingua Libre | 逐条记录 | 逐条记录 |
| `kaikki_wiktionary` | 122 | Commons 文件页 | 逐条记录 | 逐条记录 |
| `gemini_tts` | 63 | [Gemini 语音生成](https://ai.google.dev/gemini-api/docs/speech-generation) | [服务条款](https://ai.google.dev/terms) | Kore |

### 已知缺口

- **74 条 Commons 文件没有作者信息。** 源站把它们标为
  “Files with no machine-readable author”，`speaker` 记为「未署名（源站无作者信息）」。
  这不是本地丢失，是上游本就没有。
- **113 条 Kaikki 旧记录的源文件已从 Commons 下架**，因此取不到许可和署名。
  `source_url` 仍保留原始链接作为线索。

## 重新获取元数据

```bash
# 从 Commons 重新读取许可与署名，补齐真人录音的缺口
python -m tools.pronunciation_provenance_backfill

# 为 AI 语音写入来源与许可说明
python -m tools.pronunciation_synthetic_provenance
```

## 替换较弱音频

各来源独立存储，可以只针对某个 `provider` 重新生成：

```bash
# 用 ElevenLabs 替换全部 macOS 兜底音频
python -m tools.pronunciation_elevenlabs_complete --provider macos_say
```

## 许可要求

带署名的录音在展示时必须保留署名与许可链接——词卡和拼读课程里的
「音频来源」链接就来自这些字段。公有领域（`Public domain`）作品按
[公有领域标记](https://creativecommons.org/publicdomain/mark/1.0/) 标注。
AI 生成的音频按各服务商条款使用，需要标注为 AI 生成内容。
