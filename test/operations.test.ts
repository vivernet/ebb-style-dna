import { describe, expect, it } from "vitest";
import sample from "../examples/matte-enamel/passport-and-briefs.json" with { type: "json" };
import study from "../examples/matte-enamel/visual-study/style.json" with { type: "json" };
import analysis from "../examples/matte-enamel/visual-study/analysis.json" with { type: "json" };
import { createHandoff, describePassport, validateAnalysisRecord, validatePassport } from "../src/operations.js";
import { stylePassportSchema } from "../src/style.js";

/** Проверяет типовой паспорт, чтобы тесты проверяли публичную точку входа. */
const passport = stylePassportSchema.parse(sample);

describe("контракт паспорта", () => {
  it("принимает учебный паспорт и четыре брифа", () => {
    expect(validatePassport(sample)).toEqual([]);
    expect(passport.briefs).toHaveLength(4);
  });

  it("принимает пустой паспорт для ручного создания", () => {
    expect(stylePassportSchema.parse({
      schemaVersion: "0.1-draft",
      styleId: "new-style",
      revision: 1,
      rules: [],
      briefs: [],
    }).rules).toEqual([]);
  });

  it("проверяет паспорт и локальные основания визуального исследования", () => {
    const studyPassport = stylePassportSchema.parse(study);
    expect(validateAnalysisRecord(analysis, studyPassport)).toEqual([]);
    expect(JSON.parse(createHandoff(studyPassport, "compass")).rules.map((rule: { id: string }) => rule.id))
      .toEqual(["G1", "G2", "G3", "S1"]);
  });

  it("сообщает путь для повторяющегося идентификатора", () => {
    const invalid = structuredClone(sample);
    invalid.rules[1]!.id = invalid.rules[0]!.id;
    expect(validatePassport(invalid)).toContain("rules.1.id: Повторяется ID правила G1");
  });

  it("отклоняет неизвестную версию схемы с путем к полю", () => {
    const invalid = { ...sample, schemaVersion: "99.0" };
    expect(validatePassport(invalid)).toContain("schemaVersion: Неизвестная версия схемы 99.0");
  });

  it("отклоняет профиль выхода без размера", () => {
    const invalid = {
      ...sample,
      briefs: [
        { ...sample.briefs[0]!, profile: { format: "PNG", height: 512, background: "transparent" } },
        ...sample.briefs.slice(1),
      ],
    };
    expect(validatePassport(invalid).some((issue) => issue.startsWith("briefs.0.profile.width:"))).toBe(true);
  });

  it("отклоняет неподдерживаемый формат в структурированном профиле", () => {
    const invalid = {
      ...sample,
      briefs: [
        { ...sample.briefs[0]!, profile: { ...sample.briefs[0]!.profile, format: "JPEG" } },
        ...sample.briefs.slice(1),
      ],
    };
    expect(validatePassport(invalid).some((issue) => issue.startsWith("briefs.0.profile.format:"))).toBe(true);
  });

  it("проверяет обязательную прозрачность и согласованность групп SVG-профиля", () => {
    const invalidBackground = {
      ...sample,
      briefs: sample.briefs.map((brief) => brief.id === "sound" ? { ...brief, profile: { ...brief.profile, background: "opaque" } } : brief),
    };
    const invalidGroup = {
      ...sample,
      briefs: sample.briefs.map((brief) => brief.id === "sound" ? { ...brief, profile: { ...brief.profile, requiredGroups: ["sound-off"] } } : brief),
    };
    expect(validatePassport(invalidBackground).some((issue) => issue.includes("SVG-профиль должен использовать прозрачный холст"))).toBe(true);
    expect(validatePassport(invalidGroup).some((issue) => issue.includes("Начальная видимая группа должна входить в requiredGroups"))).toBe(true);
  });

  it("проверяет ссылки локальной записи анализа", () => {
    const analysis = {
      styleId: "matte-enamel",
      references: [{ id: "ref-1", origin: "synthetic-series", sha256: "a".repeat(64) }],
      observations: [{ ruleId: "G1", text: "Мягкий свет", status: "established", referenceIds: ["missing"] }],
      reservedSubject: "Новый предмет",
    };
    expect(validateAnalysisRecord(analysis, passport))
      .toContain("observations.0.referenceIds.0: неизвестный референс missing");
  });

  it("собирает только общие и подходящие правила", () => {
    const handoff = JSON.parse(createHandoff(passport, "sound"));
    expect(handoff.rules.map((rule: { id: string }) => rule.id)).toEqual(["G1", "G2", "U1"]);
    expect(handoff.brief.subject).toContain("Кнопка звука");
    expect(handoff.brief.profile).toEqual({
      format: "SVG",
      width: 64,
      height: 64,
      background: "transparent",
      viewBox: "0 0 64 64",
      requiredGroups: ["sound-on", "sound-off"],
      defaultVisibleGroup: "sound-on",
    });
    expect(describePassport(passport)).toContain("viewBox: 0 0 64 64");
    expect(describePassport(passport)).toContain("При открытии видна группа: sound-on.");
  });

  it("не переносит поля локального анализа", () => {
    const withPrivateFields = {
      ...sample,
      analysis: {
        marker: "PRIVATE_MARKER",
        path: "/private/reference.png",
        url: "https://example.invalid",
        imageData: "data:image/png;base64,PRIVATE_IMAGE_DATA",
      },
    };
    const parsed = stylePassportSchema.parse(withPrivateFields);
    expect(createHandoff(parsed, "bell")).not.toContain("PRIVATE_MARKER");
    expect(createHandoff(parsed, "bell")).not.toContain("PRIVATE_IMAGE_DATA");
    expect(describePassport(parsed)).not.toContain("/private/reference.png");
  });

  it("создает повторяемые экспорты с предыдущей редакцией", () => {
    const previous = createHandoff(passport, "bell");
    expect(createHandoff(passport, "bell")).toBe(previous);
    const revised = stylePassportSchema.parse({ ...sample, revision: 2 });
    expect(JSON.parse(createHandoff(revised, "bell")).revision).toBe(2);
    expect(JSON.parse(previous).revision).toBe(1);
  });

  it("дает диагностику для неизвестного брифа", () => {
    expect(() => createHandoff(passport, "missing")).toThrow("Бриф 'missing' не найден");
  });
});
