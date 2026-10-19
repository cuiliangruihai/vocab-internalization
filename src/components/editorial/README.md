# 可交互设计样例

状态：用户已操作并确认三个样例。它们继续用于检查[当前视觉方向](../../../docs/design/visual-direction-interview.md)和共享资产的边界状态。运行 `npm run dev` 后打开[样例入口](http://127.0.0.1:5173/docs/design/editorial-prototype.html)。

| 场景 | 检查操作 |
| --- | --- |
| [今日学习](http://127.0.0.1:5173/docs/design/editorial-prototype.html?scene=home) | 点击字母、拖动字形张力、进入练习、打开并关闭词卡。 |
| [练习与单词卡](http://127.0.0.1:5173/docs/design/editorial-prototype.html?scene=practice) | 答对、答错、重试、模拟提交失败、返回来源、完成五项练习。 |
| [进度资产](http://127.0.0.1:5173/docs/design/editorial-prototype.html?scene=assets) | 比较 0、12、36、79、80、100、回退、无目标与未知进度；拖动波形滑杆。 |

## 代码与数据边界

| 文件 | 职责 |
| --- | --- |
| `Editorial.prototype.tsx`、`editorial-prototype.css` | 独立样例的入口、演示流程与布局；通过 `?scene=` 切换。示例数据仅在内存中，刷新或切换场景后重置，不请求学习 API，也不提交学习记录。 |
| `LetterAssembly.tsx`、`editorial-assets.css` | 样例和正式页面共享的原创字母图形及资产样式。字形由系统 Georgia、SVG 切片和交互构成。 |
| `EditorialProgress.tsx` | 样例和正式页面共享的折页进度、能力刻度与双层进度。正式页面的调用约定见[进度资产契约](../progress/README.md)。 |
| `LetterAssembly.prototype.tsx`、`EditorialProgress.prototype.tsx` | 保留给样例的兼容导出。 |
| `../reactbits/WakeSlider.tsx` | 波形输入控件。来源、当前使用状态与许可见 [React Bits 资产说明](../reactbits/README.md)。 |

练习样例只演示阅读识别。答对推进一个目标；答错不推进，同一目标的错误重试只扣一次示例分数；模拟提交失败不改动数据。词卡展开时限制焦点与背景操作，Escape 关闭并恢复来源焦点。动效使用项目 token，页面打开期间切换减少动态效果也应生效；底部场景工具栏只在开发环境显示。

首页正式入口的字母自动组装每次应用会话只播放一次，用户点击仍可重放；独立样例保持每次进入自动播放，方便比较效果。数字初次载入直接显示真实值。整轮完成使用共享场景预设，分数与折页使用同一套正式资产。正式词卡的来源展开、提前显现和计分衔接在[来源词卡样例](../../../docs/design/word-card-origin-prototype.html)核验；当前生命周期与时序见[动效说明](../../motion/README.md)。

样例负责让设计决定可操作。正式页面行为由业务代码、[领域上下文](../../../CONTEXT.md)和 [UI 验收说明](../../../docs/agents/ui-verification.md)核验。
