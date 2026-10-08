# UI、前端、动效与建模文档怎么维护

- 调研日期：2026-10-03
- 范围：UI 设计系统、React 前端组件与状态、动效/视觉特效、软件领域建模，以及 3D 模型资产管线
- 方法：优先查阅标准、设计系统和创作/引擎工具的官方文档；把来源事实与本项目建议分开

## 结论

专业维护的重点不是文档数量，而是让每一种长期事实都有一个权威位置、明确负责人和更新触发条件。设计系统官方指南强调组件要经用户研究、保持一致、覆盖多种上下文并通过设备和辅助技术测试；Storybook 把组件故事定义成离散状态，可用于预览、交互测试和文档。[GOV.UK 组件发布标准](https://design-system.service.gov.uk/community/contribution-criteria/) · [Storybook：浏览 Stories](https://storybook.js.org/docs/get-started/browse-stories) · [Storybook：交互测试](https://storybook.js.org/docs/9/writing-tests/interaction-testing)

对这个 React/FastAPI 学习产品，**现在无需再新建一套 UI、动效或软件领域文档体系**。已有 `docs/design/visual-direction-interview.md`、交互样例、`src/motion/README.md`、组件 README、`docs/agents/ui-verification.md`、根目录 `CONTEXT.md`、`docs/adr/` 和 `docs/ARCHITECTURE.md`，已覆盖已确认方向、可操作样例、运行验收、实现导航和领域决策。优先理清它们的职责和更新触发条件；已确认的视觉决定与仍被用于预览、回归的样例都是有效资产，不应仅因文件名含“访谈”或“原型”就清理。

3D 模型资产管线是独立领域，只有产品真正交付可复用的网格、材质、骨骼动画或实时 3D/VFX 时才有维护价值。Blender 把资产库定义为经过整理、带含义、为了复用的数据块；Khronos 则明确 glTF 是运行时交付格式，不是保留完整创作信息的建模源格式。[Blender：资产库与资产生命周期](https://docs.blender.org/manual/en/5.2/files/asset_libraries/introduction.html) · [Khronos：glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)

## 一个简单的维护模型

“唯一事实来源”应按事实类型划分，不是强行要求整个项目只有一个文档：

| 事实 | 适合的权威来源 | 应避免 |
| --- | --- | --- |
| 当前真实行为 | 实际组件/服务代码与能验证它的测试 | 在说明文档里另抄一份实现细节，之后两边漂移 |
| 已确认的业务含义和规则 | 对应上下文的 `CONTEXT.md` / 规格；复杂、难逆转的架构选择另记 ADR | 让视觉原型或调研稿成为业务规则来源 |
| 共享视觉值和交互契约 | 设计 token 与组件代码；可视化状态以可执行 stories/测试展示 | 在多个 README 手工复制颜色、时长和组件接口 |
| 一次设计探索的证据 | 访谈/研究/原型记录，标出状态与结论 | 把每个探索稿包装成永久规范 |
| 3D 可交付文件与导出约定 | 可编辑创作源文件、资产库元数据、经目标运行时验证的导出物 | 把导出的运行时文件误当成完整可编辑源文件 |

这是对来源资料和当前仓库结构的归纳建议，不是某个标准强制的目录布局。Figma 的官方设计系统课程也指出，文档可以是设计稿注释、变量/组件说明、代码命名约定、文章或专用工具，应按受众和使用时机选择；文档需要随设计系统演进。[Figma：定义设计系统与文档](https://help.figma.com/hc/en-us/articles/14552740206743-Lesson-2-Define-your-design-system)

## 各领域需要维护什么

### UI 设计与前端组件

1. **视觉方向摘要（少量、已确认的决定）**：记录用户是谁、确认的方向、不可违反的约束、尚未决定的问题，以及实际采用的样例链接。只保留会影响之后工作的结论，不必保存每轮对话全文。设计系统的组件贡献指南支持先找已有实现，再做真实或写实原型并研究验证，而不是仅凭想法就发布成通用组件。[GOV.UK：开发组件或模式](https://design-system.service.gov.uk/community/develop-a-component-or-pattern/)
2. **设计基础值（tokens）**：颜色语义、字体、间距、边框、阴影和动效时间应在项目共享变量/类型中定义，使用说明引用变量名即可。W3C Design Tokens Community Group 格式的目标是不同设计工具之间交换 token；该报告由 Community Group 发布，**不是 W3C Recommendation/正式标准轨道**。仅有 React/CSS 客户端时，不必为了“专业”再加 JSON token 转换管线；当设计工具与多个平台需要互通时才评估。[DTCG Format Module 2025.10](https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/)
3. **组件行为和状态**：组件的默认、悬停/焦点、禁用、加载、成功、失败、空数据及窄屏差异放在组件附近，并让真实实现作为行为事实来源。Storybook 的 story 是具体组件状态；它可以被隔离预览，也可以承载交互断言和辅助可访问性检查。[Storybook：故事状态与组件文档](https://storybook.js.org/docs/get-started/browse-stories) · [Storybook：测试 UI](https://storybook.js.org/docs/writing-tests)
4. **跨页面模式**：只有当多个页面共享同一用户任务流程（例如导入、校验、失败重试）时，才需要独立模式说明；写明触发、状态、错误/恢复、可访问性和例外。否则让组件 story、功能规格和页面代码表达即可。

本项目没有必要仅为文档引入 Storybook。现有 Playwright 与隔离 QA 环境已经覆盖页面流程；若将来共享组件的变体越来越多、样例经常被复制，可以先给核心组件增加真实状态示例或 stories，再决定要不要建完整组件目录。Storybook 能力是来源事实，是否引入是本项目推断。

### 动效与视觉特效

仓库已有的 [前端动效系统调研](前端动效系统调研.md) 是**技术与方案调研快照**；实际动效 token、减少动态效果策略和 React 运行时接口应以 [`src/motion/tokens.ts`](../../src/motion/tokens.ts)、[`src/motion/motion.css`](../../src/motion/motion.css)、[`src/motion/README.md`](../../src/motion/README.md) 为准，不能再在另一个设计文档手动抄全部时长和类名。

单个效果通常不值得单独写长文。复杂到跨多个交互阶段时，记录触发条件、开始/结束状态、被打断/回退时的行为、真实数据状态、减少动态效果替代方式及运行时限制；具体演出由组件和可执行状态示例维护。W3C WCAG 2.2 的 2.3.3「交互触发动画」是 AAA 级，要求非必要的交互触发运动可关闭；`prefers-reduced-motion` 可检测用户的系统减少动态偏好。[WCAG 2.2](https://www.w3.org/TR/wcag/) · [MDN：`prefers-reduced-motion`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)

诸如 WebGL/Canvas 粒子、着色器、视频或外部特效素材，还要记录其来源/许可、运行环境、降级路径和性能预算。对 CSS 微交互，不建立一套独立的“特效规格书”；保留当前动效研究作为技术参考，并把现行规则写在代码和短 README 中即可。

### 软件领域建模（业务模型）

- **上下文说明**：领域术语、实体/值对象、关系、生命周期和业务约束，应按业务上下文记录。Microsoft 的 DDD 资料把单个限界上下文模型的职责描述为捕获该上下文的规则、行为、业务语言与约束，也说明简单 CRUD 不必机械套用复杂 DDD 模式。[Microsoft：设计微服务域模型](https://learn.microsoft.com/zh-cn/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/microservice-domain-model)
- **状态与业务规则**：对关键对象列清身份/关系、允许的状态转移、转移触发、守卫条件、不变量、时间边界与失败后果，并由测试约束实现。不是每个数据表或字段都要配一张图；只有状态难从叙述理解、或变更容易破坏规则时，才补状态图/流程图。
- **术语表**：每个术语只定义一次，其他文档链接回权威上下文说明。词汇表是查找入口，不要再维护一份含义相同却可能过期的副本。
- **ADR**：仅记录影响架构结构、关键质量属性或难以逆转的选择；包含背景、考虑过的选项、决定、取舍和状态。Microsoft 建议已接受的 ADR 作为追加日志保留；选择变化时新增一条并标为取代旧条，避免改写历史。普通 UI 微调、实现步骤和容易逆转的局部选择不需要 ADR。[Microsoft：维护 ADR](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record)
- **架构图**：系统上下文、部署或数据流只有在它们帮助沟通边界时才维护。C4 明确指出无需使用全部四层，许多团队只需要系统上下文与容器图；图应帮助定位问题，不追求图种齐全。[C4：图表层次](https://c4model.com/diagrams)

### 3D 建模（网格、材质、骨骼、动画与实时资产）

这与软件的“领域建模”无关。若项目没有 3D 资产管线，不要把下列清单塞进当前 UI 文档。

当确实有可复用 3D 资产时，建议每个资产或资产族留下精简 manifest：

- 稳定名称/ID、用途、预览图、负责人、来源与许可、状态（草稿/审阅/批准/弃用）。Blender 资产库通过整理、catalog 和 preview 帮助资产被发现、复用；Unreal 元数据例子包括创建者、用途和工作流状态。[Blender 资产库](https://docs.blender.org/manual/en/5.2/files/asset_libraries/introduction.html) · [Unreal：资产元数据](https://dev.epicgames.com/documentation/en-us/unreal-engine/asset-metadata)
- 原生可编辑源文件、依赖材质/纹理/贴图、版本，以及目标运行时导出文件和导出配置。glTF 运行时资产可以描述场景节点层级、网格、材质、相机、纹理和动画，但不保留完整建模创作过程，因此应区分例如 `.blend` 源与 `.glb` 发布物。[Khronos：glTF 设计目标及范围](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
- 静态模型的尺寸/单位、朝向、原点、网格/材质槽、贴图分辨率或体积预算；若带骨骼/动画，再补骨架层级、蒙皮、动作名、循环/事件约定。glTF 支持节点变换及 morph target 权重的关键帧数据，但动画播放顺序、自动播放和循环属于运行时行为，不由格式规范规定。
- 目标应用/渲染器中的验收记录：成功导入、材质/透明度/法线表现、骨骼和动画、LOD/压缩（若用）、包体/运行时表现。Unreal 的 Interchange 文档支持项目自定义导入 pipeline stack；Epic 的命名建议也强调较大资产库应早定一致命名，方便查找并减少冲突。[Unreal Interchange](https://dev.epicgames.com/documentation/en-us/unreal-engine/importing-assets-using-interchange-in-unreal-engine) · [Unreal 命名建议](https://dev.epicgames.com/documentation/en-us/unreal-engine/recommended-asset-naming-conventions-in-unreal-engine-projects)

以上 manifest 字段是依据 Blender/Khronos/Unreal 的数据与导入能力推导的团队清单，并非 glTF 或 Blender 要求所有项目都维护同一份表。字段按静态、绑定/动画、实时特效资产裁剪。

## 何时更新、保留或删除

| 文档/资产 | 更新触发 | 负责人建议 | 过期处理 |
| --- | --- | --- | --- |
| 已确认的视觉方向与样例 | 用户确认或推翻全局方向、可访问性/品牌约束变化 | 产品/设计决策者确认；实现者更新对应样例和资产链接 | 保留仍影响正式页面的方向、边界与选定样例；被拒绝的探索明确标记或归档 |
| token 与组件状态 | token、共享组件接口/行为、主题或支持状态变化 | 代码改动的负责人，与设计系统维护者共同审核 | 删除无调用项；若还需迁移，标为弃用并给替代项 |
| 动效 README | 运行时入口、token、减少动态策略、验收命令改变 | 动效系统代码维护者 | 文档追随代码；旧调研只在结论仍支持技术选择时保留 |
| UI 验收说明 | 命令、端口、fixture、可自动覆盖范围改变 | UI QA 环境维护者 | 报告/截图是每次运行产生的证据；只保留最近有用报告，不将它们当规则 |
| `CONTEXT.md` / 术语 | 用户确认的业务概念、规则、边界、状态含义变化 | 产品/领域决策者确认，改代码和测试的人同步实现 | 现行含义留在主上下文；已变更的业务历史不要混作现行规则 |
| ADR | 新的架构级决定被接受/被取代 | 作出决定的团队记录，代码/架构负责人校验链接 | append-only；新 ADR supersede 旧条，不删除已接受历史 |
| 3D asset manifest | 资产源、导出配置、许可、目标引擎或运行预算变化 | 模型作者 + 运行时/渲染集成负责人 | 依赖引用清理后再删资产；替代资产需标识版本/弃用，勿留不明来源文件 |
| 交互样例与访谈记录 | 等待用户选择、正式页面采用共享资产、或需要再次核验跨状态表现 | 访谈/设计执行者，方向由用户确认 | 访谈全文可精简，但不能丢掉已确认的视觉决策、验收边界和必须复看的样例；拒绝的方案可归档 |

GOV.UK Design System 使用 `Trial` / `Stable` 状态公开组件成熟度，并说明试验组件可能大幅变化或在试验后弃用；其贡献政策也要求共享资源有清楚负责人、文档与支持边界。[组件生命周期状态](https://design-system.service.gov.uk/community/component-lifecycle-statuses/) · [贡献标准](https://design-system.service.gov.uk/community/contribution-criteria/)。对本项目的建议是轻量采用“探索/已确认/弃用”标记，不必照搬他们的完整流程或定期空转审查。

## 套用到当前仓库：优先精简，不新建重复文档

| 现有内容 | 维护价值判断 | 建议边界 |
| --- | --- | --- |
| [`src/motion/README.md`](../../src/motion/README.md) + `tokens.ts` + `motion.css` | 高，承载现行实现与约束 | README 解释接口与维护规则；值/类名只在代码定义。变更效果时连同减少动态效果验证 |
| [`src/components/progress/README.md`](../../src/components/progress/README.md)、[`src/components/editorial/README.md`](../../src/components/editorial/README.md) | 高，靠近可复用资产的契约与边界 | 留下组件用途、状态语义、数据限制、来源/许可；不要抄整份访谈 |
| [`docs/agents/ui-verification.md`](../agents/ui-verification.md) + `tests/ui/` | 高，运行说明可操作，测试可重复执行 | 说明只写如何运行/覆盖边界；断言和截图本身在测试，报告为暂时证据 |
| [`CONTEXT.md`](../../CONTEXT.md) + [`docs/adr/`](../adr/) | 高，分别记录现行领域理解和难逆架构选择 | 维持 domain skill 约定；明确上下文规则与代码行为不一致时指出差异，不隐瞒 |
| [`docs/GLOSSARY.md`](../GLOSSARY.md) | 有查找价值，但标为草案且部分内容与 `CONTEXT.md` 重叠；它还包含更细的规则，不是整份重复件 | 按仓库 [`docs/agents/domain.md`](../agents/domain.md)，`CONTEXT.md` 是术语规范来源。可将词汇表变成指向规范定义的索引，或先把仍有效且缺失的细节并入上下文后再移除重复内容；不要在核对覆盖前删除 |
| [`docs/design/visual-direction-interview.md`](../design/visual-direction-interview.md) | 高，是已经确认的跨页面方向、样例范围、交互边界与验收来源；仓库指南要求全局改版先读它并复看首页、练习、进度样例 | 保留当前有效决策、验收边界和样例入口。可以删掉被拒绝探索的冗长过程，但不能把它降为可随意删除的历史记录，也不应删除已由用户确认的规则 |
| [`editorial-prototype.html`](../design/editorial-prototype.html) / [`progress-assets.html`](../design/progress-assets.html) | 高，目前仍是可操作预览和跨状态验证入口；其中 `LetterAssembly`、`EditorialProgress` 由正式页面共享 | 保留当前有效交互与边界状态。只有在不再需要预览、正式组件与 UI 测试已完整承接相同场景、且共享代码依赖已梳理后，才考虑移除一次性入口或 CSS |
| [`docs/research/前端动效系统调研.md`](前端动效系统调研.md) | 有引用的技术决策快照 | 不作为现行运行规范重复维护；当运行库/浏览器能力或项目采用方向发生改变，再核验相关结论，必要时更新并链接到 runtime README |
| [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) 的样式导航 | 中高，能帮助准确找到真实样式所有者 | 目录/所有权调整时维护；若一份表变成重复的 CSS 逐条目录，删到只剩边界和入口 |

这里建议保留的核心不是“文档越多越专业”，而是：**一份已确认的视觉决策与验收入口、仍可操作的代表性样例、一份动效运行时说明、一份可重复 QA 指南、每个重要共享资产的就近契约、一处权威领域术语/规则来源；ADR 只写架构级决策。** 3D 部分等项目开始真正维护模型资产后再落到 asset manifest 或资产 README。

## 来源

- [GOV.UK Design System：Component and pattern contribution criteria](https://design-system.service.gov.uk/community/contribution-criteria/)
- [GOV.UK Design System：Develop a component or pattern](https://design-system.service.gov.uk/community/develop-a-component-or-pattern/)
- [GOV.UK Design System：Component lifecycle statuses](https://design-system.service.gov.uk/community/component-lifecycle-statuses/)
- [Figma Learn：Define your design system — documentation](https://help.figma.com/hc/en-us/articles/14552740206743-Lesson-2-Define-your-design-system)
- [W3C Design Tokens Community Group：Format Module 2025.10](https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/)
- [Storybook：Browse stories](https://storybook.js.org/docs/get-started/browse-stories)
- [Storybook：UI testing](https://storybook.js.org/docs/writing-tests)
- [Microsoft Learn：Designing a microservice domain model](https://learn.microsoft.com/zh-cn/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/microservice-domain-model)
- [Microsoft Azure Well-Architected：Maintain an ADR](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record)
- [C4 model：Diagrams](https://c4model.com/diagrams)
- [W3C WAI：WCAG 2.2](https://www.w3.org/TR/wcag/)
- [MDN：`prefers-reduced-motion`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
- [Blender 5.2 LTS Manual：Asset Libraries and asset lifecycle](https://docs.blender.org/manual/en/5.2/files/asset_libraries/introduction.html)
- [Khronos Registry：glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
- [Epic Developer Community：Asset Metadata](https://dev.epicgames.com/documentation/en-us/unreal-engine/asset-metadata-in-unreal-engine)
- [Epic Developer Community：Importing assets using Interchange](https://dev.epicgames.com/documentation/en-us/unreal-engine/importing-assets-using-interchange-in-unreal-engine)
- [Epic Developer Community：Recommended asset naming conventions](https://dev.epicgames.com/documentation/en-us/unreal-engine/recommended-asset-naming-conventions-in-unreal-engine-projects)
