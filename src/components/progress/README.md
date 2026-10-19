# 进度资产

用户已确认白底、墨黑、纸面层次与连续空间的方向。完成度、能力分数和词表覆盖分别保留自己的数据与分母。正式页面使用以下组件，开发预览在 [进度资产页](http://127.0.0.1:5173/docs/design/progress-assets.html)。

| 资产 | 表达方式 | 使用位置 |
| --- | --- | --- |
| `ProgressMeter` | 刻度、展开条带、随前进或回退翻折的前缘 | 今日任务、学习计划、解析进度、覆盖比例、视频时间 |
| `PracticeProgressFrame` | 同一个三维场景里的口字轨道、贴地立方体与接触阴影 | 练习题目和选项四周的本轮完成度 |
| `ScoreRuler` | 0–100 刻度与游标，跨过 80 分门槛出现印章 | 词卡与学习项能力分数 |
| `ProgressMeter variant="layered"` | 对齐的纳入与阅读掌握两条进度，共用分母；掌握量限制在纳入量以内 | 词书、共同词表、试卷词汇 |
| `WakeSlider` | 速度驱动波形，支持拖动、触摸和键盘 | 首页字形张力；保留输入控件的 `slider` 语义 |

```tsx
<ProgressMeter label="今日条目" value={67} max={210} />
<PracticeProgressFrame value={3} max={50}>{practiceContent}</PracticeProgressFrame>
<ScoreRuler label="阅读识别" value={72} compact />
<ProgressMeter label="共同词表" value={297} max={1420}
  secondaryValue={12} variant="layered" />
<ProgressMeter label="后台解析" value={0} indeterminate />
```

实现位于 `../editorial/EditorialProgress.tsx`。`rail` 和 `segmented` 保留兼容接口，都展示完成度条带；能力分数独立使用 `ScoreRuler`，覆盖比例不会被误标为掌握分数。

ARIA 数值立即更新。视觉使用 `motion/tokens.ts` 的时间与曲线，减少动态效果时立即抵达新值。0 显示空轨道；没有目标与不确定进度均不提供虚假的 `aria-valuenow`。初次加载已达门槛的能力分数不播放跨越演出；回退后立即移除掌握印章。

能力分数的实际变化使用 `motion/presets.ts` 中的 300ms 计分预设，由同一个 MotionValue 同步数字、游标和刻度；游标通过 transform 移动，React 只在跨越掌握门槛时更新印章。词卡通过 `changeReady` 通知内容已经可读，计分随后开始；收回时暂停并保留当前视觉位置。独立使用时默认立即开始；减少动态效果时直接显示最终值。普通数字初次载入直接显示真实数据，后续变化才播放补间。

练习页使用 `PracticeProgressFrame` 包住题目和选项。完整口字轨道固定围住学习内容；固定斜俯视相机、不移动文字。实现位于 `cube/scene.ts` 与 `cube/shaders.ts`，使用项目已有 OGL 渲染器。同一场景中包含真实等边立方体、具有厚度的地面环网格，以及由立方体世界矩阵计算的光线遮挡阴影。地面顶面为世界 Y=0；底面在停稳时与其接触，不能用屏幕包围盒对齐代替。

从左上角顺时针前进，本轮全部完成时回到起点。轨道四边长度按立方体边长取整数，每次沿接触棱翻滚 90° 前进一个边长。完成度映射到最接近的整格位置，保证目标位置停在完整底面上；视觉位置与理想比例的偏差不超过半格，ARIA 数值始终为真实完成度。目标数较大时增加格数并调整立方体大小。

`cube/scene.ts` 用 MotionValue 表示连续翻滚位置。同一直线段共用一条速度曲线，经过中间格子时保留实际接触棱，不逐格停顿。目标更新时保留当前速度，拐角先落稳、原地转向，再进入下一段；最终目标也要落稳。回退和减少动态效果直接定位。场景只在数值变化、转向或尺寸重建时绘制，空闲时没有持续绘制循环。

`paused` 在提交和词卡覆盖期间保留视觉位置。正式练习在词卡发出 `returning` 后解除暂停，让回程和进度交叠；无来源的词卡在关闭后解除暂停。答错、重复完成同一目标和失败提交不增加完成度。动画只消费已确认的完成数，提前关闭词卡不会取消学习结果。

`onSettled(value)` 在场景抵达当前请求值并完成转向后报告该值。正式练习保留同一个场景，让最后一段走完，再显示完成字母；该回调不提交学习结果，也不阻塞操作。减少动态效果直接抵达落稳位置，仍保留三维场景。无目标或 WebGL 不可用时，组件保留可读完成度，并在非暂停状态通知落稳，避免完成演出等待失效的渲染器。

题目换行或视口变化引起的尺寸调整会重建几何，并把当前视觉位置换算到新轨道后继续动画。不要把平面降级效果称为三维。

外框保留已经测量的稳定高度，避免换题时轨道随较短内容收缩。短桌面窗口使用紧凑的题目与选项排版，并将稳定高度限制在视口剩余空间内，让首次进入和窗口缩回后都能看到底部操作与完整轨道。长题目仍按内容自然增高。对应回归见 `tests/ui/practice-entry-layout.spec.ts`。

尺寸变化的真实答题回归场景和贴地翻滚检查见 `tests/ui/practice-progress-roll.spec.ts`。画布的 `progressScene.inspect()` 提供几何与运动状态，`seek(quarter)` 把场景定位到指定翻滚位置，供几何检查使用。正常连续运动还需验证接续、拐角和停止绘制，不能只凭定位截图判断手感。

`ProgressMeter rolling` 兼容入口使用同一场景；普通 `ProgressMeter` 保留折页资产。新演示位于[进度预览的口字轨道](http://127.0.0.1:5173/docs/design/progress-assets.html#cube-frame)。

波形滑杆来源与许可见 `../reactbits/README.md` 和 `../reactbits/LICENSE.md`。预览使用示例数据，不调用学习 API。
