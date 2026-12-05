import { describe, expect, it } from "vitest";
import { hasRussianJSDoc } from "../scripts/check-jsdoc.mjs";

/** Проверяет структурный валидатор русскоязычных комментариев. */
describe("проверка JSDoc", () => {
  /** Отклоняет внутреннее объявление без комментария. */
  it("отклоняет внутренний метод без JSDoc", () => {
    expect(hasRussianJSDoc("class Example { internalMethod(): void {} }"))
      .toContain("internalMethod: отсутствует русскоязычный JSDoc");
  });

  /** Отклоняет свойство контракта, которому не добавили пояснение. */
  it("отклоняет свойство схемы без JSDoc", () => {
    expect(hasRussianJSDoc("const schema = z.object({ id: z.string() });"))
      .toContain("id: отсутствует русскоязычный JSDoc");
  });

  /** Отклоняет стрелочную функцию без пояснения. */
  it("отклоняет стрелочную функцию без JSDoc", () => {
    expect(hasRussianJSDoc("const internalTask = () => {};"))
      .toContain("internalTask: отсутствует русскоязычный JSDoc");
  });

  /** Принимает документированное объявление. */
  it("принимает русскоязычный JSDoc", () => {
    const source = "/** Проверяет значения. */\nexport function check(): void {}";
    expect(hasRussianJSDoc(source)).toEqual([]);
  });
});
