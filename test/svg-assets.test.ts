import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import plan6Fixtures from "../examples/plan-6/manifest.json" with { type: "json" };
import plan6Assessment from "../examples/plan-6/assessment.json" with { type: "json" };
import { inspectSvg, recolorSvgElement, renderSvgGroup, type SvgExpectation } from "../src/svg-assets.js";

/** Минимальный SVG с двумя именованными состояниями кнопки звука. */
const sourceSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><g id="sound-on"><path id="speaker" fill="#234567" d="M8 24h12v16H8z"/></g><g id="sound-off" display="none"><path id="mute" stroke="#345678" d="M8 24h12v16H8z"/></g></svg>', "utf8");

/** Векторный профиль учебной кнопки. */
const expectation: SvgExpectation = {
  width: 64,
  height: 64,
  viewBox: "0 0 64 64",
  requiredGroups: ["sound-on", "sound-off"],
  defaultVisibleGroup: "sound-on",
};

describe("безопасная проверка SVG plan-6", () => {
  it("проверяет все 16 подписанных учебных вариантов", () => {
    expect(plan6Fixtures.files).toHaveLength(16);
    expect(plan6Assessment.totals).toMatchObject({ files: 16, technicalPass: 16, visualReviewed: 16 });
    for (const fixture of plan6Fixtures.files) {
      const bytes = readFileSync(fixture.path);
      const metrics = inspectSvg(bytes, fixture.profile);
      const report = plan6Assessment.files.find((entry) => entry.path === fixture.path);
      expect(metrics.width).toBe(64);
      expect(metrics.height).toBe(64);
      expect(metrics.groups).toEqual(fixture.briefId === "sound" ? ["sound-on", "sound-off"] : []);
      expect(report?.technical.status).toBe("pass");
      expect(report?.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(report?.visual.readability).toBe("pass");
    }
    expect(plan6Fixtures.sampleStatus).toContain("не являются внешними генерациями");
  });

  it("извлекает профиль, ID и группы и проверяет состояние при открытии", () => {
    expect(inspectSvg(sourceSvg, expectation)).toMatchObject({
      width: 64,
      height: 64,
      viewBox: "0 0 64 64",
      ids: ["sound-on", "speaker", "sound-off", "mute"],
      groups: ["sound-on", "sound-off"],
    });
  });

  it("декодирует десятичные и шестнадцатеричные числовые XML-сущности", () => {
    const decimal = Buffer.from(sourceSvg.toString().replace('width="64"', 'width="&#54;&#52;"').replace('id="speaker"', 'id="sp&#101;aker"'), "utf8");
    const hexadecimal = Buffer.from(sourceSvg.toString().replace('width="64"', 'width="&#x36;&#x34;"').replace('id="speaker"', 'id="sp&#x65;aker"'), "utf8");
    expect(inspectSvg(decimal, expectation)).toMatchObject({ width: 64, ids: ["sound-on", "speaker", "sound-off", "mute"] });
    expect(inspectSvg(hexadecimal, expectation)).toMatchObject({ width: 64, ids: ["sound-on", "speaker", "sound-off", "mute"] });
  });

  it("отвергает DTD и объявления XML-сущностей до разбора документа", () => {
    const doctype = Buffer.from('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>', "utf8");
    const entity = Buffer.from('<!ENTITY x "unsafe"><svg/>', "utf8");
    expect(() => inspectSvg(doctype, expectation)).toThrow("DOCTYPE");
    expect(() => inspectSvg(entity, expectation)).toThrow("DOCTYPE");
  });

  it("отвергает активное содержимое и внешние ресурсы", () => {
    const script = Buffer.from(sourceSvg.toString().replace("<g id=", '<script>alert(1)</script><g id='), "utf8");
    const external = Buffer.from(sourceSvg.toString().replace('fill="#234567"', 'fill="url(https://example.test/x)"'), "utf8");
    const event = Buffer.from(sourceSvg.toString().replace('<svg ', '<svg onclick="alert(1)" '), "utf8");
    expect(() => inspectSvg(script, expectation)).toThrow("неподдерживаемый элемент");
    expect(() => inspectSvg(external, expectation)).toThrow("активное или внешнее содержимое");
    expect(() => inspectSvg(event, expectation)).toThrow("неподдерживаемый атрибут");
  });

  it("отвергает повторяющиеся ID, неправильный viewBox и отсутствующую группу", () => {
    const duplicate = Buffer.from(sourceSvg.toString().replace('id="mute"', 'id="speaker"'), "utf8");
    const wrongViewBox = Buffer.from(sourceSvg.toString().replace('viewBox="0 0 64 64"', 'viewBox="0 0 32 64"'), "utf8");
    const noGroup = Buffer.from(sourceSvg.toString().replace('id="sound-off"', 'id="silent"'), "utf8");
    expect(() => inspectSvg(duplicate, expectation)).toThrow("повторяется");
    expect(() => inspectSvg(wrongViewBox, expectation)).toThrow("viewBox");
    expect(() => inspectSvg(noGroup, expectation)).toThrow("обязательная группа");
  });

  it("считает начальную видимость с учётом всех предков групп", () => {
    for (const hiddenAttribute of ['display="none"', 'display="none "', 'opacity="0.0"', 'opacity="0%"']) {
      const hiddenAncestor = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><g ${hiddenAttribute}><g id="sound-on"><circle cx="20" cy="20" r="8" fill="#000000"/></g></g><g id="sound-off" display="none"><circle cx="40" cy="40" r="8" fill="#000000"/></g></svg>`, "utf8");
      expect(() => inspectSvg(hiddenAncestor, expectation)).toThrow("должна переключаться");
    }
  });

  it("отвергает группы, которые невозможно показать переключением", () => {
    const hiddenSoundOff = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><g id="sound-on"><circle cx="20" cy="20" r="8" fill="#000000"/></g><g display="none"><g id="sound-off"><circle cx="40" cy="40" r="8" fill="#000000"/></g></g></svg>', "utf8");
    const invisibleSoundOff = Buffer.from(sourceSvg.toString().replace('<g id="sound-off" display="none">', '<g id="sound-off" display="none" opacity="0.0">'), "utf8");
    expect(() => inspectSvg(hiddenSoundOff, expectation)).toThrow("должна переключаться");
    expect(() => inspectSvg(invisibleSoundOff, expectation)).toThrow("должна переключаться");
  });

  it("отвергает обязательные группы в неотрисовываемых контейнерах", () => {
    const groups = '<g id="sound-on"><circle cx="20" cy="20" r="8" fill="#000000"/></g><g id="sound-off" display="none"><circle cx="40" cy="40" r="8" fill="#000000"/></g>';
    for (const container of [`<defs>${groups}</defs>`, `<linearGradient id="colors">${groups}</linearGradient>`, `<title>${groups}</title>`]) {
      const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${container}</svg>`, "utf8");
      expect(() => inspectSvg(svg, expectation)).toThrow("должна переключаться");
    }
  });

  it("отвергает вложение одного звукового состояния в другое", () => {
    const nestedStates = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><g id="sound-on"><circle cx="20" cy="20" r="8" fill="#000000"/><g id="sound-off" display="none"><circle cx="40" cy="40" r="8" fill="#000000"/></g></g></svg>', "utf8");
    expect(() => inspectSvg(nestedStates, expectation)).toThrow("не должны быть вложены");
  });

  it("отвергает буквальные и числовые символы, запрещённые XML 1.0", () => {
    const numericControl = Buffer.from(sourceSvg.toString().replace("</svg>", "<title>&#x1;</title></svg>"), "utf8");
    const literalControl = Buffer.from(sourceSvg.toString().replace("</svg>", "<title>\u0001</title></svg>"), "utf8");
    expect(() => inspectSvg(numericControl, expectation)).toThrow("запрещённый XML 1.0");
    expect(() => inspectSvg(literalControl, expectation)).toThrow("запрещённый XML 1.0");
  });

  it("отвергает последовательность конца CDATA вне CDATA", () => {
    const invalidText = Buffer.from(sourceSvg.toString().replace("</svg>", "<title>bad ]]> text</title></svg>"), "utf8");
    expect(() => inspectSvg(invalidText, expectation)).toThrow("запрещённую последовательность ]]> вне CDATA");
  });

  it("использует только XML-пробелы вне корневого элемента и между атрибутами", () => {
    const source = sourceSvg.toString();
    const nonXmlWhitespaceBefore = Buffer.from(`\u00a0${source}`, "utf8");
    const nonXmlWhitespaceAfter = Buffer.from(`${source}\u00a0`, "utf8");
    const nonXmlWhitespaceInside = Buffer.from(source.replace('viewBox="0 0 64 64">', 'viewBox="0 0 64 64">\u00a0'), "utf8");
    const adjacentAttributes = Buffer.from(source.replace('width="64"', 'width="64"height="64"'), "utf8");
    expect(() => inspectSvg(nonXmlWhitespaceBefore, expectation)).toThrow("вне корневого элемента");
    expect(() => inspectSvg(nonXmlWhitespaceAfter, expectation)).toThrow("вне корневого элемента");
    expect(() => inspectSvg(nonXmlWhitespaceInside, expectation)).toThrow("вне title или desc");
    expect(() => inspectSvg(adjacentAttributes, expectation)).toThrow("должны разделяться пробелом");
  });

  it("перекрашивает только выбранный fill или stroke и перепроверяет результат", () => {
    const recolored = recolorSvgElement(sourceSvg, expectation, "speaker", "fill", "#F0A020");
    expect(recolored.toString()).toContain('id="speaker" fill="#f0a020"');
    expect(recolored.toString()).toContain('id="mute" stroke="#345678"');
    expect(inspectSvg(recolored, expectation).ids).toEqual(inspectSvg(sourceSvg, expectation).ids);
  });

  it("переключает группу только во временном предпросмотре", () => {
    const preview = renderSvgGroup(sourceSvg, expectation, "sound-off").toString();
    expect(preview).toContain('<g id="sound-on" display="none">');
    expect(preview).toContain('<g id="sound-off" display="inline">');
    expect(inspectSvg(Buffer.from(preview), { ...expectation, defaultVisibleGroup: "sound-off" }).groups).toEqual(["sound-on", "sound-off"]);
    expect(sourceSvg.toString()).toContain('<g id="sound-on">');
    expect(() => renderSvgGroup(sourceSvg, expectation, "unlisted")).toThrow("не объявлена");
  });
});
