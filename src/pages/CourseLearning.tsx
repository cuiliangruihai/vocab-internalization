import { ArrowLeft, ArrowRight, AudioLines, BookOpenText, ListMusic } from "lucide-react";
import type { View } from "../types";
import { CourseTaskAction, CourseTasksProvider } from "../components/CourseTasks";
import { PhonicsCourse, PhoneticChart } from "./PhonicsCourse";
import {
  getMorphologyTutorialPointIds,
  getMorphologyTutorialPrerequisiteIds,
  getMorphologyTutorialReferenceIds,
  morphologyLearningStages,
  morphologyLessons,
  morphologySources,
  morphologyTutorials,
  type MorphologyLesson,
  type MorphologyOverviewSectionGroup,
  type MorphologyTutorial,
} from "./morphology-lessons";
import "./course-learning.css";

type CourseView = Extract<View, { name: "courses" | "courseLessons" | "courseLesson" }>;

const morphologyCourseId = "morphology";
const morphologyLessonById = new Map(morphologyLessons.map((lesson) => [lesson.id, lesson]));
const morphologyTutorialById = new Map(morphologyTutorials.map((tutorial) => [tutorial.id, tutorial]));

function getPrerequisites(tutorialId: string) {
  const tutorial = morphologyTutorialById.get(tutorialId);
  if (!tutorial) return [];
  return (tutorial.kind === "morpheme" ? getMorphologyTutorialReferenceIds(tutorial) : getMorphologyTutorialPrerequisiteIds(tutorial))
    .map((prerequisiteId) => morphologyTutorialById.get(prerequisiteId))
    .filter((prerequisite): prerequisite is MorphologyTutorial => prerequisite !== undefined);
}

type CourseTutorialSection = {
  id: string;
  title: string;
  definition: string;
  examples: MorphologyLesson["examples"];
  note: string;
};

function getTutorialSections(tutorial: MorphologyTutorial): CourseTutorialSection[] {
  if (tutorial.kind !== "overview") return [];
  const groupedSectionsByPointId = new Map<string, MorphologyOverviewSectionGroup>();
  for (const group of tutorial.sectionGroups ?? []) {
    for (const pointId of group.pointIds) groupedSectionsByPointId.set(pointId, group);
  }
  const displayedGroupIds = new Set<string>();
  return tutorial.sectionIds.flatMap((lessonId) => {
    const group = groupedSectionsByPointId.get(lessonId);
    if (group) {
      if (displayedGroupIds.has(group.id)) return [];
      displayedGroupIds.add(group.id);
      return [group];
    }
    const lesson = morphologyLessonById.get(lessonId);
    return lesson ? [{
      id: lesson.id,
      title: lesson.title,
      definition: lesson.definition,
      examples: lesson.examples,
      note: lesson.note,
    }] : [];
  });
}

function getLearningStage(tutorial: MorphologyTutorial) {
  const stage = morphologyLearningStages.find((item) =>
    item.tutorialIds?.includes(tutorial.id) || item.categories?.includes(tutorial.category),
  );
  if (!stage) throw new Error(`Missing morphology learning stage for tutorial: ${tutorial.id}`);
  return stage;
}

function TutorialExamples({ examples, label }: { examples: MorphologyLesson["examples"]; label: string }) {
  return (
    <section className="course-tutorial-examples" aria-label={label}>
      {examples.map((example) => (
        <div className="course-tutorial-example" key={`${example.result}-${example.meaning}`}>
          <div className="course-tutorial-breakdown" lang="en">
            {example.parts.map((part, index) => (
              <span className="course-tutorial-part-group" key={`${part.text}-${index}`}>
                {index > 0 && <span className="course-tutorial-operator" aria-hidden="true">+</span>}
                <span className={`course-tutorial-part course-tutorial-part--${part.role}`}>{part.text}</span>
              </span>
            ))}
            <span className="course-tutorial-arrow" aria-hidden="true">→</span>
            <strong className="course-tutorial-result">{example.result}</strong>
          </div>
          <p>{example.meaning}</p>
        </div>
      ))}
    </section>
  );
}

export function CourseLearning({ view, setView }: { view: CourseView; setView: (view: View) => void }) {
  return <CourseTasksProvider><CourseLearningContent view={view} setView={setView} /></CourseTasksProvider>;
}

function CourseLearningContent({ view, setView }: { view: CourseView; setView: (view: View) => void }) {
  if (view.name === "courses") {
    return (
      <div className="course-page course-page--directory">
        <header className="course-page-heading">
          <p className="course-eyebrow">LANGUAGE KNOWLEDGE</p>
          <h1>课程</h1>
          <p>按主题阅读英语语言知识教程。</p>
        </header>
        <section className="course-topic-list" aria-label="课程主题">
          <button type="button" className="course-topic-button" aria-labelledby="course-topic-morphology-title" aria-describedby="course-topic-morphology-description" onClick={() => setView({ name: "courseLessons", courseId: morphologyCourseId })}>
            <span className="course-topic-icon" aria-hidden="true"><BookOpenText size={22} strokeWidth={1.8} /></span>
            <span className="course-topic-copy">
              <span className="course-topic-kicker">语言知识</span>
              <strong id="course-topic-morphology-title">构词法</strong>
              <small id="course-topic-morphology-description">逐步积累常见词根和词缀，用例词练习推断词义。</small>
            </span>
            <ArrowRight className="course-topic-arrow" size={20} aria-hidden="true" />
          </button>
          <button type="button" className="course-topic-button" aria-labelledby="course-topic-phonics-title" aria-describedby="course-topic-phonics-description" onClick={() => setView({ name: "courseLessons", courseId: "phonics" })}>
            <span className="course-topic-icon" aria-hidden="true"><AudioLines size={22} strokeWidth={1.8} /></span>
            <span className="course-topic-copy">
              <span className="course-topic-kicker">读音与拼写</span>
              <strong id="course-topic-phonics-title">自然拼读</strong>
              <small id="course-topic-phonics-description">5 个进阶阶段、26 个核心单元，覆盖从短元音 CVC 到长元音与多音节切分。</small>
            </span>
            <ArrowRight className="course-topic-arrow" size={20} aria-hidden="true" />
          </button>
          <button type="button" className="course-topic-button" aria-labelledby="course-topic-phonetic-chart-title" aria-describedby="course-topic-phonetic-chart-description" onClick={() => setView({ name: "courseLessons", courseId: "phonetic-chart" })}>
            <span className="course-topic-icon" aria-hidden="true"><ListMusic size={22} strokeWidth={1.8} /></span>
            <span className="course-topic-copy">
              <span className="course-topic-kicker">读音参考</span>
              <strong id="course-topic-phonetic-chart-title">DJ 音标图表</strong>
              <small id="course-topic-phonetic-chart-description">逐个听 44 个音素，查看口型提示并跟读例词。</small>
            </span>
            <ArrowRight className="course-topic-arrow" size={20} aria-hidden="true" />
          </button>
        </section>
      </div>
    );
  }

  if (view.courseId === "phonics") {
    return <PhonicsCourse view={view} setView={setView} />;
  }

  if (view.courseId === "phonetic-chart") {
    return <PhoneticChart setView={setView} />;
  }

  if (view.name === "courseLessons") {
    const renderTutorialList = (tutorials: MorphologyTutorial[], label: string, isParallelStage: boolean) => (
      <ol className="course-lesson-list" aria-label={label}>
        {tutorials.map((tutorial, index) => {
          const prerequisites = getPrerequisites(tutorial.id);
          const titleId = `course-lesson-title-${tutorial.id}`;
          const summaryId = `course-lesson-summary-${tutorial.id}`;
          const relationId = `course-lesson-relation-${tutorial.id}`;
          const relationLabel = prerequisites.length > 0
            ? prerequisites.length === 1
              ? `${tutorial.kind === "morpheme" ? "相关参考" : "必要前置"}：${prerequisites[0].title}`
              : `${tutorial.kind === "morpheme" ? "相关参考" : "必要前置"}：${prerequisites.length} 篇教程`
            : isParallelStage ? "本组内可并行学习" : "可直接开始";
          const descriptionIds = [tutorial.kind === "overview" ? summaryId : null, relationId].filter(Boolean).join(" ");
          return (
            <li key={tutorial.id}>
              <button
                type="button"
                className="course-lesson-link"
                aria-labelledby={titleId}
                aria-describedby={descriptionIds}
                onClick={() => setView({ name: "courseLesson", courseId: view.courseId, lessonId: tutorial.id })}
              >
                <span className="course-lesson-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                <span className="course-lesson-copy">
                  <span id={titleId} className="course-lesson-title">{tutorial.title}</span>
                  {tutorial.kind === "overview" && <span id={summaryId} className="course-lesson-summary">{tutorial.summary}</span>}
                  <span id={relationId} className={`course-lesson-relation${prerequisites.length ? " course-lesson-relation--prerequisite" : ""}`}>
                    {relationLabel}
                  </span>
                </span>
                <ArrowRight className="course-lesson-arrow" size={18} aria-hidden="true" />
              </button>
              <CourseTaskAction courseId={view.courseId} lessonId={tutorial.id} compact />
            </li>
          );
        })}
      </ol>
    );

    return (
      <div className="course-page course-page--lessons">
        <button type="button" className="course-back-link" onClick={() => setView({ name: "courses" })}>
          <ArrowLeft size={17} aria-hidden="true" />
          <span>全部课程</span>
        </button>
        <header className="course-page-heading course-page-heading--lessons">
          <p className="course-eyebrow">教程目录</p>
          <h1>构词法</h1>
          <p>先从常见前缀、后缀和词根积累词义线索。每个知识点配例词和应用选择题，答题后查看讲解，再按复习安排巩固。基础术语放在末尾供查阅。</p>
        </header>
        <div className="course-learning-stages" aria-label="构词法学习路径">
          {morphologyLearningStages.map((stage, stageIndex) => (
            <section className={`course-learning-stage course-learning-stage--${stage.mode}`} key={stage.id} aria-labelledby={`course-stage-${stage.id}`}>
              <header className="course-learning-stage-heading">
                <span className="course-stage-number" aria-hidden="true">{String(stageIndex + 1).padStart(2, "0")}</span>
                <div>
                  <h2 id={`course-stage-${stage.id}`}>{stage.title}</h2>
                  <p>{stage.description}</p>
                </div>
              </header>
              {stage.tutorialIds && renderTutorialList(
                stage.tutorialIds
                  .map((tutorialId) => morphologyTutorialById.get(tutorialId))
                  .filter((tutorial): tutorial is MorphologyTutorial => tutorial !== undefined),
                `${stage.title}教程`,
                false,
              )}
              {stage.categories?.map((category, categoryIndex) => {
                const tutorials = morphologyTutorials.filter((tutorial) => tutorial.kind === "morpheme" && tutorial.category === category);
                const categoryId = `course-category-${stage.id}-${categoryIndex}`;
                return (
                  <section className="course-lesson-category" key={category} aria-labelledby={categoryId}>
                    <header className="course-lesson-category-heading">
                      <h3 id={categoryId}>{category}</h3>
                      {stage.mode === "parallel" && <span>组内可并行</span>}
                    </header>
                    {stage.mode === "parallel" && <p className="course-parallel-caption">同组内容没有前后依赖；推荐顺序只用于整理阅读次序。</p>}
                    {renderTutorialList(tutorials, `${category}教程`, stage.mode === "parallel")}
                  </section>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    );
  }

  const tutorialIndex = morphologyTutorials.findIndex((tutorial) => tutorial.id === view.lessonId);
  if (tutorialIndex < 0) {
    return <CourseLearningContent view={{ name: "courseLessons", courseId: view.courseId }} setView={setView} />;
  }

  const tutorial = morphologyTutorials[tutorialIndex];
  const previous = morphologyTutorials[tutorialIndex - 1];
  const next = morphologyTutorials[tutorialIndex + 1];
  const learningStage = getLearningStage(tutorial);
  const prerequisites = getPrerequisites(tutorial.id);
  const sections = getTutorialSections(tutorial);
  const sourceIds = tutorial.kind === "overview"
    ? [...new Set(tutorial.sectionIds.flatMap((lessonId) => morphologyLessonById.get(lessonId)?.sources ?? []))]
    : tutorial.sources;

  return (
    <div className="course-page course-page--reader">
      <button type="button" className="course-back-link" onClick={() => setView({ name: "courseLessons", courseId: view.courseId })}>
        <ArrowLeft size={17} aria-hidden="true" />
        <span>返回教程列表</span>
      </button>
      <article className="course-reader course-tutorial-card" aria-labelledby="course-lesson-title">
        <header className="course-tutorial-card-heading">
          <div className="course-tutorial-card-meta">
            <span className="course-eyebrow">{tutorial.category}</span>
            <span className="course-tutorial-card-meta-detail">
              {tutorial.kind === "overview" ? `综合教程 · ${tutorial.sectionIds.length} 个要点` : "积累知识点"}
              {` · ${tutorialIndex + 1} / ${morphologyTutorials.length}`}
            </span>
          </div>
          <div className={`course-tutorial-card-lead${tutorial.kind === "overview" ? " course-tutorial-card-lead--overview" : ""}`}>
            {tutorial.kind === "morpheme" && (
              <div className="course-tutorial-card-term">
                <span className="course-tutorial-card-form" lang="en">{tutorial.form}</span>
                <small>{tutorial.formType}</small>
              </div>
            )}
            <div className="course-tutorial-card-copy">
              <h1 id="course-lesson-title">{tutorial.title}</h1>
              <p>{tutorial.definition}</p>
            </div>
          </div>
        </header>

        {tutorial.kind === "overview" ? (
          <section className="course-tutorial-sections" aria-label="本篇知识点">
            {sections.map((section, sectionIndex) => {
              const sectionTitleId = `course-tutorial-section-${tutorial.id}-${section.id}`;
              return (
                <section className="course-tutorial-section" key={section.id} aria-labelledby={sectionTitleId}>
                  <h2 id={sectionTitleId}><span>{String(sectionIndex + 1).padStart(2, "0")}</span>{section.title}</h2>
                  <p className="course-tutorial-section-definition">{section.definition}</p>
                  <TutorialExamples examples={section.examples} label={`${section.title}例子`} />
                  <aside className="course-tutorial-section-note"><p>{section.note}</p></aside>
                </section>
              );
            })}
          </section>
        ) : (
          <>
            <TutorialExamples examples={tutorial.examples} label="构词拆分例子" />
            <aside className="course-tutorial-note"><p>{tutorial.note}</p></aside>
          </>
        )}

        {(prerequisites.length > 0 || learningStage.mode === "parallel") && (
          <section className="course-tutorial-relations" aria-labelledby="course-tutorial-relations-title">
            {prerequisites.length > 0 ? (
              <>
                <h2 id="course-tutorial-relations-title">{tutorial.kind === "morpheme" ? "相关参考" : "必要前置"}</h2>
                <p>{tutorial.kind === "morpheme" ? "需要时可查阅这些概念：" : "本篇会用到以下基础内容："}</p>
                <ul>
                  {prerequisites.map((prerequisite) => (
                    <li key={prerequisite.id}>
                      <button
                        type="button"
                        onClick={() => setView({ name: "courseLesson", courseId: view.courseId, lessonId: prerequisite.id })}
                        aria-label={`${tutorial.kind === "morpheme" ? "打开参考教程" : "打开前置教程"}：${prerequisite.title}`}
                      >
                        <span>{prerequisite.title}</span>
                        <ArrowRight size={16} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <h2 id="course-tutorial-relations-title">并行积累</h2>
            )}
            {learningStage.mode === "parallel" && <p className="course-tutorial-parallel-note">同组词根词缀可从例词直接开始积累，相关概念可以随时查阅。</p>}
          </section>
        )}

        <details className="course-tutorial-sources">
          <summary>参考资料</summary>
          <ul>
            {sourceIds.map((sourceId) => {
              const source = morphologySources[sourceId];
              return <li key={sourceId}><a href={source.href} target="_blank" rel="noreferrer">{source.label}</a></li>;
            })}
          </ul>
        </details>

        <CourseTaskAction courseId={view.courseId} lessonId={tutorial.id} setView={setView} />
        <nav className="course-reader-navigation" aria-label="教程导航">
          <button type="button" className="course-step-button" disabled={!previous} onClick={() => previous && setView({ name: "courseLesson", courseId: view.courseId, lessonId: previous.id })}>
            <ArrowLeft size={17} aria-hidden="true" />
            <span>上一篇</span>
          </button>
          <button type="button" className="course-step-button" disabled={!next} onClick={() => next && setView({ name: "courseLesson", courseId: view.courseId, lessonId: next.id })}>
            <span>下一篇</span>
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </nav>
      </article>
    </div>
  );
}
