import { createHash } from "node:crypto";
import { analysisRecordSchema, stylePassportSchema, type StylePassport } from "./style.js";

/** Проверяет входные данные паспорта и возвращает сообщения с JSON-путями. */
export function validatePassport(input: unknown): string[] {
  const result = stylePassportSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map(
    /** Формирует сообщение с путём до поля. */
    (issue) => {
    const path = issue.path.length ? issue.path.join(".") : "$";
    return `${path}: ${issue.message}`;
    }
  );
}

/** Проверяет ссылочную целостность локальных оснований анализа. */
export function validateAnalysisRecord(input: unknown, passport: StylePassport): string[] {
  const parsed = analysisRecordSchema.safeParse(input);
  if (!parsed.success) {
    return parsed.error.issues.map(
      /** Формирует локальную ошибку с путём до поля. */
      (issue) => `${issue.path.join(".") || "$"}: ${issue.message}`,
    );
  }
  const referenceIds = new Set(parsed.data.references.map(
    /** Возвращает ID каждого локального референса. */
    (reference) => reference.id,
  ));
  const ruleIds = new Set(passport.rules.map(
    /** Возвращает ID каждого известного правила. */
    (rule) => rule.id,
  ));
  const errors: string[] = [];
  const observationById = new Map<string, typeof parsed.data.observations[number]>();
  for (const [index, observation] of parsed.data.observations.entries()) {
    if (!observation.id) continue;
    if (observationById.has(observation.id)) {
      errors.push(`observations.${index}.id: повторяется ID наблюдения ${observation.id}`);
    } else {
      observationById.set(observation.id, observation);
    }
  }
  for (const [index, observation] of parsed.data.observations.entries()) {
    if (observation.ruleId && !ruleIds.has(observation.ruleId)) {
      errors.push(`observations.${index}.ruleId: неизвестное правило ${observation.ruleId}`);
    }
    for (const [referenceIndex, referenceId] of observation.referenceIds.entries()) {
      if (!referenceIds.has(referenceId)) {
        errors.push(`observations.${index}.referenceIds.${referenceIndex}: неизвестный референс ${referenceId}`);
      }
    }
    for (const conflictId of observation.conflictIds ?? []) {
      const conflictingObservation = observationById.get(conflictId);
      if (!conflictingObservation) {
        errors.push(`observations.${index}.conflictIds: неизвестное наблюдение ${conflictId}`);
      } else if (!observation.id || !conflictingObservation.conflictIds?.includes(observation.id)) {
        errors.push(`observations.${index}.conflictIds: ссылка ${conflictId} не является взаимной`);
      } else if (observation.feature !== conflictingObservation.feature || observation.value === conflictingObservation.value) {
        errors.push(`observations.${index}.conflictIds: связанная запись не имеет противоположного значения того же признака`);
      }
    }
  }
  for (const [approvalIndex, approval] of (parsed.data.transferApprovals ?? []).entries()) {
    for (const [referenceIndex, referenceId] of approval.referenceIds.entries()) {
      if (!referenceIds.has(referenceId)) {
        errors.push(`transferApprovals.${approvalIndex}.referenceIds.${referenceIndex}: неизвестный референс ${referenceId}`);
      }
    }
  }
  return errors;
}

/** Формирует Markdown-представление паспорта для чтения человеком. */
export function describePassport(passport: StylePassport): string {
  const lines = [
    `# ${passport.styleId}`,
    "",
    `Схема ${passport.schemaVersion}, редакция ${passport.revision}.`,
    "",
    "## Правила",
    "",
  ];
  for (const rule of passport.rules) {
    lines.push(`- **${rule.id}** (${rule.scope}): ${rule.text}`);
  }
  lines.push("", "## Брифы", "");
  for (const brief of passport.briefs) {
    const profile = brief.profile;
    const background = profile.background === "transparent" ? "прозрачный фон" : "непрозрачный фон";
    lines.push(`### ${brief.id}`, "", `Категория: ${brief.category}.`, `Объект: ${brief.subject}.`, `Выход: ${profile.format}, ${profile.width} × ${profile.height}, ${background}.`);
    if (profile.format === "SVG") {
      lines.push(`viewBox: ${profile.viewBox ?? `0 0 ${profile.width} ${profile.height}`}.`);
      if (profile.requiredGroups?.length) lines.push(`Обязательные группы: ${profile.requiredGroups.join(", ")}.`);
      if (profile.defaultVisibleGroup) lines.push(`При открытии видна группа: ${profile.defaultVisibleGroup}.`);
    }
    if (brief.model3d) {
      lines.push(`Модель: ${brief.model3d.format}, ${brief.model3d.units}, ось вверх ${brief.model3d.upAxis}, лицевая ${brief.model3d.frontAxis}, размер ${brief.model3d.dimensions.x} × ${brief.model3d.dimensions.y} × ${brief.model3d.dimensions.z} м, допуск ${brief.model3d.sizeTolerancePercent}%.`);
      for (const texture of brief.model3d.textures) {
        lines.push(`Текстура ${texture.id}: ${texture.mimeType}, ${texture.width} × ${texture.height}.`);
      }
      lines.push(`Камера: ${brief.model3d.camera.view}, масштаб ${brief.model3d.camera.orthographicScale} м, высота ${brief.model3d.camera.elevationDegrees}°.`);
      lines.push(`Кадр: ${brief.model3d.render.format}, ${brief.model3d.render.width} × ${brief.model3d.render.height} px, фон ${brief.model3d.render.background}, движок ${brief.model3d.render.engine}, сэмплы ${brief.model3d.render.samples}, EV ${brief.model3d.render.exposure}.`);
      lines.push(`Свет ключевой: позиция ${brief.model3d.render.lights.key.position.join(", ")} м, RGB ${brief.model3d.render.lights.key.color.join(", ")}, ${brief.model3d.render.lights.key.energy} Вт, размер ${brief.model3d.render.lights.key.size} м.`);
      lines.push(`Свет заполняющий: позиция ${brief.model3d.render.lights.fill.position.join(", ")} м, RGB ${brief.model3d.render.lights.fill.color.join(", ")}, ${brief.model3d.render.lights.fill.energy} Вт, размер ${brief.model3d.render.lights.fill.size} м.`);
    }
    if (brief.acceptance) lines.push(`Критерий: ${brief.acceptance}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/** Собирает разрешённые поля паспорта для выбранного брифа. */
export function createHandoff(passport: StylePassport, briefId: string): string {
  const brief = passport.briefs.find(
    /** Ищет бриф с запрошенным идентификатором. */
    (candidate) => candidate.id === briefId,
  );
  if (!brief) throw new Error(`Бриф '${briefId}' не найден`);
  const rules = passport.rules
    .filter(
      /** Оставляет общие правила и правила категории брифа. */
      (rule) => rule.scope === "all" || rule.scope === brief.category,
    )
    .map(
      /** Копирует только разрешённые сериализуемые поля правила. */
      ({ id, scope, text }) => ({ id, scope, text }),
    );
  const content = {
    schemaVersion: passport.schemaVersion,
    styleId: passport.styleId,
    revision: passport.revision,
    brief: {
      id: brief.id,
      category: brief.category,
      subject: brief.subject,
      profile: { ...brief.profile },
      ...(brief.model3d ? { model3d: structuredClone(brief.model3d) } : {}),
      ...(brief.acceptance ? { acceptance: brief.acceptance } : {}),
    },
    rules,
  };
  const digest = createHash("sha256").update(JSON.stringify(content)).digest("hex");
  return `${JSON.stringify({ ...content, sha256: digest }, null, 2)}\n`;
}
