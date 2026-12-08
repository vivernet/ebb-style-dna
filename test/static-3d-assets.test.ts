import { createHash } from "node:crypto";
import { copyFile, cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createHandoff } from "../src/operations.js";
import {
  importStaticExternalReturn,
  prepareStaticExternalJob,
  createStaticPilot,
  inspectGlb,
  sha256Bytes,
  validateStaticVisualAssessment,
  validateStaticVariantManifest,
} from "../src/static-3d-assets.js";
import { stylePassportSchema } from "../src/style.js";

/** Изолированные каталоги внешнего пакета для проверки возврата. */
const temporaryRoots: string[] = [];

/** Находит итоговый манифест одного из восьми синтетических вариантов. */
const variantManifest = (variantId: string): string => resolve(
  "examples/matte-enamel/static-3d/results",
  "variants",
  variantId,
  "manifest.json",
);

/** Изменяет JSON glTF без изменения двоичных вершин, сохраняя валидную структуру GLB. */
const mutateGlbJson = (bytes: Buffer, mutate: (document: Record<string, unknown>) => void): Buffer => {
  const chunks: Array<{ type: number; bytes: Buffer }> = [];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32LE(offset);
    const type = bytes.readUInt32LE(offset + 4);
    offset += 8;
    const chunk = Buffer.from(bytes.subarray(offset, offset + length));
    offset += length;
    if (type === 0x4e4f534a) {
      const document = JSON.parse(chunk.toString("utf8").replace(/[\u0000\u0020]+$/u, "")) as Record<string, unknown>;
      mutate(document);
      const encoded = Buffer.from(JSON.stringify(document), "utf8");
      const padded = Buffer.alloc(Math.ceil(encoded.length / 4) * 4, 0x20);
      encoded.copy(padded);
      chunks.push({ type, bytes: padded });
    } else {
      chunks.push({ type, bytes: chunk });
    }
  }
  const totalLength = 12 + chunks.reduce((sum, chunk) => sum + 8 + chunk.bytes.length, 0);
  const result = Buffer.alloc(totalLength);
  result.write("glTF", 0, "ascii");
  result.writeUInt32LE(2, 4);
  result.writeUInt32LE(totalLength, 8);
  offset = 12;
  for (const chunk of chunks) {
    result.writeUInt32LE(chunk.bytes.length, offset);
    result.writeUInt32LE(chunk.type, offset + 4);
    chunk.bytes.copy(result, offset + 8);
    offset += 8 + chunk.bytes.length;
  }
  return result;
};

/** Извлекает JSON-сцену из контейнера GLB для проверки экспортированных материалов. */
const readGlbDocument = (bytes: Buffer): Record<string, unknown> => {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32LE(offset);
    const type = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (length > bytes.length - offset) throw new Error("Повреждённая длина части GLB в тесте");
    if (type === 0x4e4f534a) {
      return JSON.parse(bytes.toString("utf8", offset, offset + length).replace(/[\u0000\u0020]+$/u, "")) as Record<string, unknown>;
    }
    offset += length;
  }
  throw new Error("JSON-часть GLB не найдена в тестовом файле");
};

/** Удаляет тестовые каталоги после завершения набора. */
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("статические 3D-ассеты Plan-7", () => {
  /** Отклоняет вершины GLB, если их двоичные координаты расходятся с заявленными границами. */
  it("сверяет фактические POSITION-координаты с границами accessor", async () => {
    const bytes = await readFile(join(dirname(variantManifest("bell-passport-v1")), "model.glb"));
    let offset = 12;
    let json: { accessors: Array<{ bufferView: number; count: number; byteOffset?: number }>; bufferViews: Array<{ byteOffset?: number; byteStride?: number }> } | undefined;
    let binaryStart = -1;
    while (offset + 8 <= bytes.length) {
      const length = bytes.readUInt32LE(offset);
      const type = bytes.readUInt32LE(offset + 4);
      offset += 8;
      if (type === 0x4e4f534a) json = JSON.parse(bytes.toString("utf8", offset, offset + length).replace(/[\u0000\u0020]+$/u, "")) as typeof json;
      if (type === 0x004e4942) binaryStart = offset;
      offset += length;
    }
    expect(json).toBeDefined();
    expect(binaryStart).toBeGreaterThan(0);
    const accessor = json?.accessors[0];
    const view = accessor ? json?.bufferViews[accessor.bufferView] : undefined;
    expect(accessor).toBeDefined();
    expect(view).toBeDefined();
    const start = binaryStart + (view?.byteOffset ?? 0) + (accessor?.byteOffset ?? 0);
    const stride = view?.byteStride ?? 12;
    for (let index = 0; index < (accessor?.count ?? 0); index += 1) {
      bytes.fill(0, start + index * stride, start + index * stride + 12);
    }
    await expect(inspectGlb(bytes)).rejects.toThrow("Границы accessor POSITION не совпадают с фактическими координатами вершин");
  });

  /** Отклоняет примитивы со схлопнутыми индексами и слоты материалов с неверными ссылками. */
  it("проверяет бинарные индексы и ссылки текстур материалов", async () => {
    const source = await readFile(join(dirname(variantManifest("keeper-passport-v1")), "model.glb"));
    const corruptedIndices = Buffer.from(source);
    let offset = 12;
    let document: {
      meshes: Array<{ primitives: Array<{ indices: number }> }>;
      accessors: Array<{ bufferView: number; count: number; componentType: number; byteOffset?: number }>;
      bufferViews: Array<{ byteOffset?: number }>;
    } | undefined;
    let binaryStart = -1;
    while (offset + 8 <= corruptedIndices.length) {
      const length = corruptedIndices.readUInt32LE(offset);
      const type = corruptedIndices.readUInt32LE(offset + 4);
      offset += 8;
      if (type === 0x4e4f534a) document = JSON.parse(corruptedIndices.toString("utf8", offset, offset + length).replace(/[\u0000\u0020]+$/u, "")) as typeof document;
      if (type === 0x004e4942) binaryStart = offset;
      offset += length;
    }
    const indexAccessor = document?.accessors[document.meshes[0]!.primitives[0]!.indices];
    const indexView = indexAccessor ? document?.bufferViews[indexAccessor.bufferView] : undefined;
    const componentBytes = indexAccessor?.componentType === 5121 ? 1 : indexAccessor?.componentType === 5123 ? 2 : 4;
    const indexStart = binaryStart + (indexView?.byteOffset ?? 0) + (indexAccessor?.byteOffset ?? 0);
    for (let index = 0; index < (indexAccessor?.count ?? 0); index += 1) {
      corruptedIndices.fill(0, indexStart + index * componentBytes, indexStart + (index + 1) * componentBytes);
    }
    await expect(inspectGlb(corruptedIndices)).rejects.toThrow("только вырожденные треугольники");

    const badMaterial = mutateGlbJson(source, (json) => {
      const materials = json.materials as Array<{ pbrMetallicRoughness: { metallicRoughnessTexture: { index: number } } }>;
      materials[0]!.pbrMetallicRoughness.metallicRoughnessTexture.index = 999;
    });
    await expect(inspectGlb(badMaterial)).rejects.toThrow("ссылается на отсутствующую текстуру");
  });

  /** Проверяет лицевую ось после мирового поворота корневого узла. */
  it("учитывает вращение узлов при вычислении лицевой оси", async () => {
    const source = await readFile(join(dirname(variantManifest("keeper-passport-v1")), "model.glb"));
    const rotated = mutateGlbJson(source, (json) => {
      const scenes = json.scenes as Array<{ nodes: number[] }>;
      const nodes = json.nodes as Array<{ rotation?: number[] }>;
      nodes[scenes[0]!.nodes[0]!]!.rotation = [0, 1, 0, 0];
    });
    await expect(inspectGlb(rotated)).resolves.toMatchObject({ frontAxis: "-Z" });
  });

  /** Проверяет восемь зафиксированных моделей и обратную совместимость прежнего handoff. */
  it("сверяет GLB/PNG восьми вариантов и сохраняет старый raster handoff", async () => {
    const root = resolve("examples/matte-enamel/static-3d/results");
    const pilot = JSON.parse(await readFile(join(root, "manifest.json"), "utf8")) as {
      variants: Array<{ id: string; path: string; method: string; briefId: string }>;
    };
    expect(pilot.variants).toHaveLength(8);
    expect(pilot.variants.filter((variant) => variant.method === "passport")).toHaveLength(4);
    expect(pilot.variants.filter((variant) => variant.method === "free-description")).toHaveLength(4);
    for (const variant of pilot.variants) {
      const checked = await validateStaticVariantManifest(join(root, variant.path));
      expect(checked.variantId).toBe(variant.id);
      expect(checked.briefId).toBe(variant.briefId);
      expect(checked.artifacts.glbMetrics.imageCount).toBe(1);
      expect(checked.artifacts.glbMetrics.frontAxis).toBe("+Z");
      expect(checked.artifacts.frameMetrics.cornerAlpha).toEqual([0, 0, 0, 0]);
      if (variant.id === "bell-free-v1" || variant.id === "keeper-free-v1") {
        const document = readGlbDocument(await readFile(join(root, "variants", variant.id, "model.glb")));
        const materials = document.materials as Array<{ name: string; pbrMetallicRoughness: { baseColorFactor: number[] } }>;
        if (variant.id === "bell-free-v1") {
          expect(materials.find((material) => material.name === "Enamel")?.pbrMetallicRoughness.baseColorFactor).toEqual([0.75, expect.closeTo(0.42), expect.closeTo(0.22), 1]);
        } else {
          expect(materials.find((material) => material.name === "Coat")?.pbrMetallicRoughness.baseColorFactor).toEqual([expect.closeTo(0.10), 0.25, expect.closeTo(0.43), 1]);
        }
      }
      const review = await validateStaticVisualAssessment(
        join(root, "variants", variant.id, "visual-assessment.json"),
      );
      expect(review.glbSha256).toBe(checked.artifacts.glb.sha256);
      expect(review.viewer.independentOfBlender).toBe(true);
      expect(review.technicalStatus).toBe("PASS");
      expect(review.ownerDecision).toBe("pending");
    }

    const legacy = stylePassportSchema.parse(JSON.parse(await readFile("examples/matte-enamel/passport-and-briefs.json", "utf8")));
    const originalHandoff = JSON.parse(createHandoff(legacy, "bell")) as { brief: { profile: { format: string }; model3d?: unknown } };
    expect(originalHandoff.brief.profile.format).toBe("PNG");
    expect(originalHandoff.brief).not.toHaveProperty("model3d");

    const current = stylePassportSchema.parse(JSON.parse(await readFile("examples/matte-enamel/static-3d/passport.json", "utf8")));
    const modelHandoff = JSON.parse(createHandoff(current, "bell")) as { brief: { model3d: { format: string; textures: Array<{ width: number; height: number }> } } };
    expect(modelHandoff.brief.model3d.format).toBe("GLB");
    expect(modelHandoff.brief.model3d.textures[0]).toMatchObject({ width: 256, height: 256 });
    expect(modelHandoff.brief.model3d.render).toMatchObject({ format: "PNG", width: 512, height: 512 });
    const keeperHandoff = JSON.parse(createHandoff(current, "keeper")) as { brief: { profile: { format: string }; model3d: { render: { format: string; height: number } } } };
    expect(keeperHandoff.brief.profile.format).toBe("WebP");
    expect(keeperHandoff.brief.model3d.render).toMatchObject({ format: "PNG", height: 1024 });
  });

  /** Проверяет экспорт внешнего задания, приём возврата и защиту принятой версии. */
  it("принимает целостный внешний возврат и отклоняет изменённый пакет без перезаписи", async () => {
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan7-return-"));
    temporaryRoots.push(testRoot);
    const sourceManifestPath = variantManifest("bell-passport-v1");
    const jobDirectory = join(testRoot, "external-job");
    const jobPath = await prepareStaticExternalJob(sourceManifestPath, jobDirectory);
    const job = JSON.parse(await readFile(jobPath, "utf8")) as {
      variantId: string;
      requestSha256: string;
    };
    const requestManifest = JSON.parse(await readFile(join(jobDirectory, "request-manifest.json"), "utf8")) as {
      artifacts: { glb: { path: string }; frame: { path: string } };
    };
    const [requestGlbBytes, requestFrameBytes] = await Promise.all([
      readFile(join(jobDirectory, requestManifest.artifacts.glb.path)),
      readFile(join(jobDirectory, requestManifest.artifacts.frame.path)),
    ]);
    const glbBytes = mutateGlbJson(requestGlbBytes, (document) => {
      const materials = document.materials as Array<{ pbrMetallicRoughness: { baseColorFactor: number[] } }>;
      materials[0]!.pbrMetallicRoughness.baseColorFactor[0] = 0.65;
    });
    const frameBytes = await sharp(requestFrameBytes).modulate({ brightness: 0.9 }).png().toBuffer();
    const returnDirectory = join(testRoot, "return");
    await cp(jobDirectory, returnDirectory, { recursive: true });
    const glbPath = join(returnDirectory, "model.glb");
    const framePath = join(returnDirectory, "frame.png");
    await Promise.all([writeFile(glbPath, glbBytes), writeFile(framePath, frameBytes)]);
    const returnManifestPath = join(returnDirectory, "return-manifest.json");
    const returnManifest = {
      schemaVersion: "1.0",
      variantId: job.variantId,
      returnId: "external-check-v1",
      requestSha256: job.requestSha256,
      files: [
        { role: "glb", path: "model.glb", sha256: sha256Bytes(glbBytes) },
        { role: "frame", path: "frame.png", sha256: sha256Bytes(frameBytes) },
      ],
    };
    await writeFile(returnManifestPath, `${JSON.stringify(returnManifest, null, 2)}\n`);

    const acceptedRoot = join(testRoot, "accepted");
    const acceptedPath = await importStaticExternalReturn(returnManifestPath, acceptedRoot);
    expect(await readFile(join(acceptedPath, "model.glb"))).toEqual(glbBytes);
    expect(await readFile(join(acceptedPath, "frame.png"))).toEqual(frameBytes);
    const savedRequestBytes = await readFile(join(acceptedPath, "request-manifest.json"));
    const savedRequest = JSON.parse(savedRequestBytes.toString("utf8")) as { variantId: string };
    expect(savedRequest.variantId).toBe("bell-passport-v1");
    expect(sha256Bytes(savedRequestBytes)).toBe(job.requestSha256);
    expect(await importStaticExternalReturn(returnManifestPath, acceptedRoot)).toBe(acceptedPath);

    const shiftedGlb = mutateGlbJson(glbBytes, (document) => {
      const scenes = document.scenes as Array<{ nodes: number[] }>;
      const nodes = document.nodes as Array<{ translation?: number[] }>;
      const rootNode = scenes[0]!.nodes[0]!;
      nodes[rootNode]!.translation = [100, 100, 100];
    });
    await writeFile(glbPath, shiftedGlb);
    returnManifest.returnId = "off-origin-return";
    returnManifest.files[0]!.sha256 = sha256Bytes(shiftedGlb);
    await writeFile(returnManifestPath, `${JSON.stringify(returnManifest, null, 2)}\n`);
    await expect(importStaticExternalReturn(returnManifestPath, acceptedRoot)).rejects.toThrow("bottom-center");

    await writeFile(glbPath, glbBytes);
    returnManifest.returnId = "external-check-v1";
    returnManifest.files[0]!.sha256 = sha256Bytes(glbBytes);
    await writeFile(returnManifestPath, `${JSON.stringify(returnManifest, null, 2)}\n`);
    const acceptedManifestPath = join(acceptedPath, "return-manifest.json");
    const acceptedManifest = JSON.parse(await readFile(acceptedManifestPath, "utf8")) as { requestSha256: string };
    acceptedManifest.requestSha256 = "e".repeat(64);
    await writeFile(acceptedManifestPath, `${JSON.stringify(acceptedManifest, null, 2)}\n`);
    await expect(importStaticExternalReturn(returnManifestPath, acceptedRoot)).rejects.toThrow("занят другой версией");
    expect(await readFile(join(acceptedPath, "model.glb"))).toEqual(glbBytes);

    returnManifest.requestSha256 = "f".repeat(64);
    await writeFile(returnManifestPath, `${JSON.stringify(returnManifest, null, 2)}\n`);
    await expect(importStaticExternalReturn(returnManifestPath, acceptedRoot)).rejects.toThrow("другому варианту");

    await writeFile(framePath, "повреждённый возврат");
    returnManifest.requestSha256 = job.requestSha256;
    await writeFile(returnManifestPath, `${JSON.stringify(returnManifest, null, 2)}\n`);
    await expect(importStaticExternalReturn(returnManifestPath, acceptedRoot)).rejects.toThrow("SHA-256");
    expect(await readFile(join(acceptedPath, "model.glb"))).toEqual(glbBytes);
  });

  /** Отклоняет абсолютные пути и попытки выхода за каталог варианта. */
  it("отказывает при изменении манифеста или пути за пределы пакета", async () => {
    const source = variantManifest("keeper-passport-v1");
    const original = JSON.parse(await readFile(source, "utf8")) as { artifacts: { frame: { path: string; sha256: string } } };
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan7-path-"));
    temporaryRoots.push(testRoot);
    const sourceRoot = dirname(source);
    await cp(sourceRoot, testRoot, { recursive: true });
    const copiedManifestPath = join(testRoot, "manifest.json");
    const copied = JSON.parse(await readFile(copiedManifestPath, "utf8")) as { artifacts: { frame: { path: string; sha256: string } } };
    copied.artifacts.frame.path = "../../outside.png";
    await writeFile(copiedManifestPath, `${JSON.stringify(copied, null, 2)}\n`);
    expect(original.artifacts.frame.sha256).toMatch(/^[a-f0-9]{64}$/u);
    await expect(validateStaticVariantManifest(copiedManifestPath)).rejects.toThrow("Путь выходит за корень");
    const bytes = await readFile(join(sourceRoot, original.artifacts.frame.path));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(original.artifacts.frame.sha256);
  });

  /** Отклоняет внешний symlink для манифеста, стилевого входа и каждого упаковываемого артефакта. */
  it.each(["styleInput", "source", "glb", "frame", "texture"] as const)(
    "не читает и не упаковывает %s через ссылку за корень",
    async (role) => {
      const sourceManifest = variantManifest("bell-passport-v1");
      const sourceRoot = dirname(sourceManifest);
      const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan12-symlink-"));
      temporaryRoots.push(testRoot);
      const packageRoot = join(testRoot, "package");
      await cp(sourceRoot, packageRoot, { recursive: true });
      const manifestPath = join(packageRoot, "manifest.json");
      const copied = JSON.parse(await readFile(manifestPath, "utf8")) as {
        styleInput: { path: string; sha256: string };
        artifacts: Record<"source" | "glb" | "frame" | "texture", { path: string; sha256: string }>;
      };
      const record = role === "styleInput" ? copied.styleInput : copied.artifacts[role];
      const originalPath = join(packageRoot, record.path);
      const outsidePath = join(testRoot, `outside-${role}${extname(record.path)}`);
      const linkName = `escaped-${role}${extname(record.path)}`;
      const linkPath = join(packageRoot, linkName);
      await cp(originalPath, outsidePath);
      await symlink(outsidePath, linkPath);
      record.path = linkName;
      await writeFile(manifestPath, `${JSON.stringify(copied, null, 2)}\n`);

      const outputPath = join(testRoot, "external-job");
      await expect(prepareStaticExternalJob(manifestPath, outputPath)).rejects.toThrow("Файл разрешается вне корня пакета");
      await expect(readFile(join(outputPath, "external-job.json"))).rejects.toThrow();
      expect(sha256Bytes(await readFile(outsidePath))).toBe(record.sha256);
    },
  );

  /** Принимает внутренний alias-файл, но использует его канонический источник при упаковке. */
  it("упаковывает внутреннюю символическую ссылку как обычный проверенный файл", async () => {
    const sourceManifest = variantManifest("bell-passport-v1");
    const sourceRoot = dirname(sourceManifest);
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan12-internal-symlink-"));
    temporaryRoots.push(testRoot);
    const packageRoot = join(testRoot, "package");
    await cp(sourceRoot, packageRoot, { recursive: true });
    const manifestPath = join(packageRoot, "manifest.json");
    const copied = JSON.parse(await readFile(manifestPath, "utf8")) as {
      styleInput: { path: string; sha256: string };
    };
    const originalPath = join(packageRoot, copied.styleInput.path);
    const linkPath = join(packageRoot, "style-input-alias.json");
    await symlink(originalPath, linkPath);
    copied.styleInput.path = "style-input-alias.json";
    await writeFile(manifestPath, `${JSON.stringify(copied, null, 2)}\n`);

    const outputPath = join(testRoot, "external-job");
    const jobPath = await prepareStaticExternalJob(manifestPath, outputPath);
    const packageManifest = JSON.parse(await readFile(join(outputPath, "request-manifest.json"), "utf8")) as {
      styleInput: { path: string; sha256: string };
    };
    expect(await readFile(join(outputPath, packageManifest.styleInput.path))).toEqual(await readFile(originalPath));
    expect(sha256Bytes(await readFile(join(outputPath, packageManifest.styleInput.path)))).toBe(packageManifest.styleInput.sha256);
    expect(jobPath).toBe(join(outputPath, "external-job.json"));
  });

  /** Очищает все завершившиеся копии, если одна из записей внешнего пакета падает. */
  it("удаляет частичный пакет после ошибки копирования и сохраняет исходник", async () => {
    const sourceManifest = variantManifest("bell-passport-v1");
    const sourceRoot = dirname(sourceManifest);
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan12-copy-failure-"));
    temporaryRoots.push(testRoot);
    const packageRoot = join(testRoot, "package");
    await cp(sourceRoot, packageRoot, { recursive: true });
    const manifestPath = join(packageRoot, "manifest.json");
    const originalManifest = await readFile(manifestPath);
    let copyNumber = 0;
    const failingCopy = async (source: string, destination: string): Promise<void> => {
      copyNumber += 1;
      if (copyNumber === 2) throw new Error("Тестовый сбой копирования");
      await copyFile(source, destination);
    };
    const outputPath = join(testRoot, "external-job");

    await expect(prepareStaticExternalJob(manifestPath, outputPath, { copyFile: failingCopy })).rejects.toThrow("Тестовый сбой копирования");
    await expect(readdir(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(manifestPath)).toEqual(originalManifest);
    expect(copyNumber).toBe(5);
  });

  /** Отклоняет манифест, который сам разрешается за пределы своего каталога пакета. */
  it("отклоняет внешний symlink на манифест", async () => {
    const sourceManifest = variantManifest("bell-passport-v1");
    const sourceRoot = dirname(sourceManifest);
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan12-manifest-symlink-"));
    temporaryRoots.push(testRoot);
    const packageRoot = join(testRoot, "package");
    await cp(sourceRoot, packageRoot, { recursive: true });
    const outsideManifest = join(testRoot, "outside-manifest.json");
    await cp(join(packageRoot, "manifest.json"), outsideManifest);
    const manifestAlias = join(packageRoot, "manifest-alias.json");
    await symlink(outsideManifest, manifestAlias);

    await expect(validateStaticVariantManifest(manifestAlias)).rejects.toThrow("Манифест разрешается вне корня пакета");
  });

  /** Переносит полный результат в чистый каталог и проверяет защиту от повторного использования ID. */
  it("повторно проверяет комплект в чистом каталоге и запрещает перезапись непустого каталога пилота", async () => {
    const testRoot = await mkdtemp(join(tmpdir(), "ebb-plan7-clean-copy-"));
    temporaryRoots.push(testRoot);
    const sourceRoot = resolve("examples/matte-enamel/static-3d/results");
    const cleanRoot = join(testRoot, "clean-copy");
    await cp(sourceRoot, cleanRoot, { recursive: true });
    const pilot = JSON.parse(await readFile(join(cleanRoot, "manifest.json"), "utf8")) as {
      inputManifest: { path: string; sha256: string };
      variants: Array<{ path: string }>;
    };
    expect(pilot.variants).toHaveLength(8);
    expect(sha256Bytes(await readFile(join(cleanRoot, pilot.inputManifest.path)))).toBe(pilot.inputManifest.sha256);
    for (const variant of pilot.variants) {
      await validateStaticVariantManifest(join(cleanRoot, variant.path));
    }

    const outputRoot = join(testRoot, "existing-pilot");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(outputRoot));
    const sentinel = join(outputRoot, "accepted.txt");
    await writeFile(sentinel, "keep");
    await expect(createStaticPilot(
      "examples/matte-enamel/static-3d/passport.json",
      "examples/matte-enamel/static-3d/free-descriptions.json",
      outputRoot,
    )).rejects.toThrow("уже содержит данные");
    expect(await readFile(sentinel, "utf8")).toBe("keep");
  });
});
