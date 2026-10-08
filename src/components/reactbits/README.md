# React Bits 资产来源与使用状态

来源：[React Bits](https://github.com/DavidHDev/react-bits)，于 2026-10-02 引入。组件许可与再分发条件见 [LICENSE.md](LICENSE.md)。

| 资产 | 原用途 | 当前状态 |
| --- | --- | --- |
| WakeSlider | 随拖动速度变化的波形滑杆 | 正在使用：今日任务的字形张力控件，以及设计和进度样例。支持指针、触摸、键盘与滑杆语义。 |
| PatternWaves | 半色调波纹背景 | 源码保留，正式页面未引用。 |
| TechText | 描边文字与动态揭示 | 源码保留，正式页面未引用。 |
| ElectricLogo | 发光轮廓标志 | 源码保留，正式页面未引用。 |
| SpotlightCard | 指针跟随的卡片光效 | 源码保留，正式页面未引用。 |
| ClickSpark | 激活控件时的粒子反馈 | 源码保留，正式页面未引用。 |

WakeSlider 使用项目已有的 `framer-motion` 依赖和共享动效变量。重新启用保留组件时，应核对减少动态效果、低性能设备、键盘输入及运行时降级，并在本表更新使用状态。当前视觉方向见[已确认的界面方向](../../../docs/design/visual-direction-interview.md)。

[玻璃字母图](../../assets/lexicon-glass-a.webp)由内置 imagegen 工具生成，当前未用于正式页面。原始提示词：an isolated optical glass and chromium lowercase a, cold white and ice blue light filaments, transparent background, physically detailed CGI, without a backdrop or additional text.
