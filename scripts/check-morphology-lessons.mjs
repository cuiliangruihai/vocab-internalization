import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lessonFile = path.join(root, "src", "pages", "morphology-lessons.ts");
const source = readFileSync(lessonFile, "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
});
const sandbox = { exports: {} };
vm.runInNewContext(outputText, sandbox, { filename: lessonFile });

const {
  morphologyLessons,
  morphologySources,
  morphologyTutorials,
  morphologyLearningStages,
  morphologyAccumulationCategories,
  morphologyPrerequisitesByCategory,
  morphologyPrerequisitesByLessonId,
  getMorphologyPrerequisiteIds,
  getMorphologyTutorialPointIds,
  getMorphologyTutorialPrerequisiteIds,
} = sandbox.exports;
const errors = [];
const partRoles = new Set(["prefix", "root", "combining-form", "base", "suffix", "word", "form"]);

function requireText(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${label}: expected non-empty text`);
    return false;
  }
  return true;
}

function validateSource(sourceId, lessonTitle) {
  if (typeof sourceId !== "string" || !Object.hasOwn(morphologySources, sourceId)) {
    errors.push(`${lessonTitle}: unknown source ID ${JSON.stringify(sourceId)}`);
    return;
  }

  const sourceEntry = morphologySources[sourceId];
  requireText(sourceEntry.label, `Source ${sourceId} label`);
  if (!requireText(sourceEntry.href, `Source ${sourceId} URL`)) return;

  try {
    const url = new URL(sourceEntry.href);
    if (url.protocol !== "https:") errors.push(`Source ${sourceId}: URL must use HTTPS`);
  } catch {
    errors.push(`Source ${sourceId}: invalid URL ${JSON.stringify(sourceEntry.href)}`);
  }
}

function validatePrerequisiteCycles(ids, label, getPrerequisiteIds) {
  const visiting = new Set();
  const visited = new Set();
  function visit(id, path = []) {
    if (visiting.has(id)) {
      errors.push(`${label} cycle: ${[...path, id].join(" -> ")}`);
      return;
    }
    if (visited.has(id) || !ids.has(id)) return;
    visiting.add(id);
    for (const prerequisiteId of getPrerequisiteIds(id)) {
      visit(prerequisiteId, [...path, id]);
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of ids) visit(id);
}

if (!Array.isArray(morphologyLessons) || morphologyLessons.length === 0) {
  errors.push("Morphology lessons: expected a non-empty array");
} else {
  const seenIds = new Set();
  const seenTitles = new Set();

  morphologyLessons.forEach((lesson, index) => {
    const label = `Lesson ${index + 1}`;
    if (!lesson || typeof lesson !== "object") {
      errors.push(`${label}: expected an object`);
      return;
    }

    const hasTitle = requireText(lesson.title, `${label} title`);
    const title = hasTitle ? lesson.title.trim() : label;
    requireText(lesson.id, `${title} ID`);
    requireText(lesson.category, `${title} category`);
    requireText(lesson.form, `${title} form`);
    requireText(lesson.formType, `${title} form type`);
    requireText(lesson.definition, `${title} definition`);
    requireText(lesson.note, `${title} note`);

    if (typeof lesson.id === "string" && lesson.id.trim()) {
      const normalizedId = lesson.id.trim().toLowerCase();
      if (seenIds.has(normalizedId)) errors.push(`${title}: duplicate lesson ID ${lesson.id}`);
      seenIds.add(normalizedId);
    }
    if (hasTitle) {
      const normalizedTitle = lesson.title.trim().toLowerCase();
      if (seenTitles.has(normalizedTitle)) errors.push(`Duplicate lesson title ${lesson.title}`);
      seenTitles.add(normalizedTitle);
    }

    if (!Array.isArray(lesson.examples) || lesson.examples.length === 0) {
      errors.push(`${title}: expected at least one example`);
    } else {
      lesson.examples.forEach((example, exampleIndex) => {
        const exampleLabel = `${title} example ${exampleIndex + 1}`;
        if (!example || typeof example !== "object") {
          errors.push(`${exampleLabel}: expected an object`);
          return;
        }
        requireText(example.result, `${exampleLabel} result`);
        requireText(example.meaning, `${exampleLabel} meaning`);
        if (!Array.isArray(example.parts) || example.parts.length === 0) {
          errors.push(`${exampleLabel}: expected at least one part`);
        } else {
          example.parts.forEach((part, partIndex) => {
            const partLabel = `${exampleLabel} part ${partIndex + 1}`;
            if (!part || typeof part !== "object") {
              errors.push(`${partLabel}: expected an object`);
              return;
            }
            requireText(part.text, `${partLabel} text`);
            if (!partRoles.has(part.role)) errors.push(`${partLabel}: unknown role ${JSON.stringify(part.role)}`);
          });
        }
      });
    }

    if (!Array.isArray(lesson.sources) || lesson.sources.length === 0) {
      errors.push(`${title}: expected at least one source`);
    } else {
      lesson.sources.forEach((sourceId) => validateSource(sourceId, title));
    }
  });

  const lessonIds = new Set(morphologyLessons.map((lesson) => lesson.id));
  const categories = new Set(morphologyLessons.map((lesson) => lesson.category));
  const accumulationCategorySet = new Set(morphologyAccumulationCategories);
  const tutorialIds = new Set();
  const coveredLessonIds = new Map();

  if (!Array.isArray(morphologyTutorials) || morphologyTutorials.length === 0) {
    errors.push("Morphology tutorials: expected a non-empty array");
  } else {
    for (const tutorial of morphologyTutorials) {
      requireText(tutorial.id, "Tutorial ID");
      requireText(tutorial.title, `Tutorial ${tutorial.id} title`);
      if (tutorialIds.has(tutorial.id)) errors.push(`Duplicate tutorial ID ${tutorial.id}`);
      tutorialIds.add(tutorial.id);

      if (tutorial.kind !== "overview" && tutorial.kind !== "morpheme") {
        errors.push(`${tutorial.id}: unknown tutorial kind ${JSON.stringify(tutorial.kind)}`);
        continue;
      }
      if (tutorial.kind === "overview") {
        requireText(tutorial.category, `Tutorial ${tutorial.id} category`);
        requireText(tutorial.form, `Tutorial ${tutorial.id} form`);
        requireText(tutorial.formType, `Tutorial ${tutorial.id} form type`);
        requireText(tutorial.definition, `Tutorial ${tutorial.id} definition`);
        requireText(tutorial.summary, `Tutorial ${tutorial.id} summary`);
        if (!Array.isArray(tutorial.sectionIds)) {
          errors.push(`${tutorial.id}: expected section IDs`);
          continue;
        }
        const groupIds = new Set();
        const groupedPointIds = new Set();
        for (const group of tutorial.sectionGroups ?? []) {
          requireText(group.id, `Tutorial ${tutorial.id} section group ID`);
          requireText(group.title, `Tutorial ${tutorial.id} section group title`);
          requireText(group.definition, `Tutorial ${tutorial.id} section group definition`);
          requireText(group.note, `Tutorial ${tutorial.id} section group note`);
          if (groupIds.has(group.id)) errors.push(`${tutorial.id}: duplicate section group ID ${group.id}`);
          groupIds.add(group.id);
          if (!Array.isArray(group.pointIds) || group.pointIds.length < 2) {
            errors.push(`${tutorial.id} ${group.id}: expected at least two grouped knowledge points`);
            continue;
          }
          if (!Array.isArray(group.examples) || group.examples.length === 0) {
            errors.push(`${tutorial.id} ${group.id}: expected at least one example`);
          }
          for (const pointId of group.pointIds) {
            if (!tutorial.sectionIds.includes(pointId)) errors.push(`${tutorial.id} ${group.id}: unknown knowledge point ${pointId}`);
            if (groupedPointIds.has(pointId)) errors.push(`${tutorial.id}: knowledge point ${pointId} appears in multiple section groups`);
            groupedPointIds.add(pointId);
          }
        }
      } else if (!accumulationCategorySet.has(tutorial.category)) {
        errors.push(`${tutorial.id}: a standalone tutorial must belong to an accumulation category`);
      }

      const pointIds = getMorphologyTutorialPointIds(tutorial);
      if (pointIds.length === 0) errors.push(`${tutorial.id}: expected at least one lesson or section`);
      for (const pointId of pointIds) {
        if (!lessonIds.has(pointId)) {
          errors.push(`${tutorial.id}: unknown knowledge point ${pointId}`);
          continue;
        }
        const previousOwner = coveredLessonIds.get(pointId);
        if (previousOwner) errors.push(`${pointId}: appears in both ${previousOwner} and ${tutorial.id}`);
        coveredLessonIds.set(pointId, tutorial.id);
        const lesson = morphologyLessons.find((item) => item.id === pointId);
        if (tutorial.kind === "overview" && accumulationCategorySet.has(lesson.category)) {
          errors.push(`${tutorial.id}: accumulation item ${pointId} must remain standalone`);
        }
        if (tutorial.kind === "morpheme" && tutorial.id !== pointId) {
          errors.push(`${tutorial.id}: standalone tutorial ID must match its knowledge point ID`);
        }
      }
    }
  }

  for (const lessonId of lessonIds) {
    if (!coveredLessonIds.has(lessonId)) errors.push(`${lessonId}: missing from the course tutorials`);
  }

  const assignedTutorialIds = new Map();
  const stageDisplayOrder = [];
  if (!Array.isArray(morphologyLearningStages) || morphologyLearningStages.length === 0) {
    errors.push("Morphology learning stages: expected a non-empty array");
  } else {
    for (const stage of morphologyLearningStages) {
      requireText(stage.title, "Learning stage title");
      requireText(stage.description, `Learning stage ${stage.title} description`);
      for (const tutorialId of stage.tutorialIds ?? []) {
        const tutorial = morphologyTutorials.find((item) => item.id === tutorialId);
        if (!tutorial) {
          errors.push(`Learning stage ${stage.title}: unknown tutorial ${tutorialId}`);
          continue;
        }
        if (tutorial.kind !== "overview") errors.push(`Learning stage ${stage.title}: accumulation item ${tutorialId} should be grouped by category`);
        if (assignedTutorialIds.has(tutorialId)) errors.push(`${tutorialId}: assigned to more than one learning stage`);
        assignedTutorialIds.set(tutorialId, stage.id);
        stageDisplayOrder.push(tutorialId);
      }
      for (const category of stage.categories ?? []) {
        if (!categories.has(category) || !accumulationCategorySet.has(category)) {
          errors.push(`Learning stage ${stage.title}: unknown or non-accumulation category ${category}`);
        }
        const tutorials = morphologyTutorials.filter((tutorial) => tutorial.kind === "morpheme" && tutorial.category === category);
        if (tutorials.length === 0) errors.push(`Learning stage ${stage.title}: category ${category} has no tutorials`);
        for (const tutorial of tutorials) {
          if (assignedTutorialIds.has(tutorial.id)) errors.push(`${tutorial.id}: assigned to more than one learning stage`);
          assignedTutorialIds.set(tutorial.id, stage.id);
          stageDisplayOrder.push(tutorial.id);
        }
      }
    }
  }

  for (const tutorial of morphologyTutorials) {
    if (!assignedTutorialIds.has(tutorial.id)) errors.push(`${tutorial.id}: missing from learning stages`);
  }
  const tutorialOrder = morphologyTutorials.map((tutorial) => tutorial.id);
  if (stageDisplayOrder.length !== tutorialOrder.length || stageDisplayOrder.some((tutorialId, index) => tutorialId !== tutorialOrder[index])) {
    errors.push("Learning stage display order must match the recommended previous/next tutorial order");
  }

  function validatePrerequisiteMap(map, validKeys, label, { checkSelfPrerequisite = false } = {}) {
    for (const [key, prerequisiteIds] of Object.entries(map ?? {})) {
      if (!validKeys.has(key)) errors.push(`${label}: unknown lesson or category ${key}`);
      if (!Array.isArray(prerequisiteIds)) {
        errors.push(`${label} ${key}: expected an array of lesson IDs`);
        continue;
      }
      for (const prerequisiteId of prerequisiteIds) {
        if (!lessonIds.has(prerequisiteId)) errors.push(`${label} ${key}: unknown prerequisite ${prerequisiteId}`);
        if (checkSelfPrerequisite && key === prerequisiteId) errors.push(`${key}: cannot be its own prerequisite`);
      }
    }
  }

  validatePrerequisiteMap(morphologyPrerequisitesByCategory, categories, "Category prerequisites");
  validatePrerequisiteMap(morphologyPrerequisitesByLessonId, lessonIds, "Lesson prerequisites", { checkSelfPrerequisite: true });

  const lessonOrder = new Map(morphologyLessons.map((lesson, index) => [lesson.id, index]));
  for (const lesson of morphologyLessons) {
    for (const prerequisiteId of getMorphologyPrerequisiteIds(lesson)) {
      if (lessonOrder.has(prerequisiteId) && lessonOrder.get(prerequisiteId) >= lessonOrder.get(lesson.id)) {
        errors.push(`${lesson.id}: prerequisite ${prerequisiteId} must appear earlier in the recommended order`);
      }
    }
  }

  const tutorialOrderIndex = new Map(morphologyTutorials.map((tutorial, index) => [tutorial.id, index]));
  for (const tutorial of morphologyTutorials) {
    for (const prerequisiteId of getMorphologyTutorialPrerequisiteIds(tutorial)) {
      if (!tutorialIds.has(prerequisiteId)) errors.push(`${tutorial.id}: unknown tutorial prerequisite ${prerequisiteId}`);
      if (tutorialOrderIndex.has(prerequisiteId) && tutorialOrderIndex.get(prerequisiteId) >= tutorialOrderIndex.get(tutorial.id)) {
        errors.push(`${tutorial.id}: prerequisite tutorial ${prerequisiteId} must appear earlier in the recommended order`);
      }
    }
  }

  const lessonById = new Map(morphologyLessons.map((lesson) => [lesson.id, lesson]));
  validatePrerequisiteCycles(lessonIds, "Prerequisite", (lessonId) =>
    getMorphologyPrerequisiteIds(lessonById.get(lessonId)),
  );
  const tutorialById = new Map(morphologyTutorials.map((tutorial) => [tutorial.id, tutorial]));
  validatePrerequisiteCycles(tutorialIds, "Tutorial prerequisite", (tutorialId) =>
    getMorphologyTutorialPrerequisiteIds(tutorialById.get(tutorialId)),
  );
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Morphology data passed: ${morphologyTutorials.length} tutorials cover ${morphologyLessons.length} knowledge points.`);
}
