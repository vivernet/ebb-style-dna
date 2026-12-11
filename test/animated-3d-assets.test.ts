import { describe, expect, it } from "vitest";
import { inspectAnimatedGlb, parseAnimatedBrowserReport } from "../src/animated-3d-assets.js";

const boneNames = ["root", "spine", "neck", "head", "upper_arm.L", "upper_arm.R", "forearm.R", "hand.R"];

/** Собирает минимальный корректный GLB для регрессионной проверки skin и POSITION. */
const createSkinnedGlb = (options: {
  position?: [number, number, number];
  meshSkin?: number;
  jointIndices?: [number, number, number, number];
  weights?: [number, number, number, number];
} = {}): Buffer => {
  const binary = Buffer.alloc(544);
  const position = options.position ?? [0, 0, 0];
  position.forEach((value, index) => binary.writeFloatLE(value, index * 4));
  binary.set(options.jointIndices ?? [6, 7, 0, 0], 12);
  (options.weights ?? [0.5, 0.5, 0, 0]).forEach((value, index) => binary.writeFloatLE(value, 16 + index * 4));
  for (let matrix = 0; matrix < 8; matrix += 1) {
    for (let diagonal = 0; diagonal < 4; diagonal += 1) binary.writeFloatLE(1, 32 + matrix * 64 + (diagonal * 4 + diagonal) * 4);
  }

  const meshNode: { name: string; mesh: number; skin?: number } = { name: "character-mesh", mesh: 0 };
  if (options.meshSkin !== undefined) meshNode.skin = options.meshSkin;
  const document = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 12 },
      { buffer: 0, byteOffset: 12, byteLength: 4 },
      { buffer: 0, byteOffset: 16, byteLength: 16 },
      { buffer: 0, byteOffset: 32, byteLength: 512 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 1, type: "VEC3" },
      { bufferView: 1, componentType: 5121, count: 1, type: "VEC4" },
      { bufferView: 2, componentType: 5126, count: 1, type: "VEC4" },
      { bufferView: 3, componentType: 5126, count: 8, type: "MAT4" },
    ],
    nodes: [...boneNames.map((name) => ({ name })), meshNode],
    skins: [{ joints: boneNames.map((_, index) => index), inverseBindMatrices: 3 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, material: 0 }] }],
    materials: [{ name: "LanternGlass" }],
  };
  const json = Buffer.from(JSON.stringify(document));
  const jsonPadded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
  json.copy(jsonPadded);
  const totalLength = 12 + 8 + jsonPadded.length + 8 + binary.length;
  const glb = Buffer.alloc(totalLength);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLength, 8);
  glb.writeUInt32LE(jsonPadded.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(glb, 20);
  const binaryHeader = 20 + jsonPadded.length;
  glb.writeUInt32LE(binary.length, binaryHeader);
  glb.writeUInt32LE(0x004e4942, binaryHeader + 4);
  binary.copy(glb, binaryHeader + 8);
  return glb;
};

describe("animated GLB validation", () => {
  /** Отклоняет исторический report 1.0 как текущую приёмку и не изменяет его байты. */
  it("сохраняет report 1.0 историческим свидетельством без нового PASS", () => {
    const historicalBytes = Buffer.from('{"schemaVersion":"1.0","event":"WIN"}\n', "utf8");
    const originalText = historicalBytes.toString("utf8");
    expect(() => parseAnimatedBrowserReport(historicalBytes.toString("utf8"))).toThrow("историческое свидетельство");
    expect(historicalBytes.toString("utf8")).toBe(originalText);
  });

  it("rejects mesh nodes that are not attached to the validated skin", async () => {
    await expect(inspectAnimatedGlb(createSkinnedGlb({ meshSkin: 0 }), false)).resolves.toMatchObject({ weightedPrimitives: 1 });
    await expect(inspectAnimatedGlb(createSkinnedGlb(), false)).rejects.toThrow("Mesh node для mesh 0 не ссылается на проверяемый skin 0");
  });

  it("rejects non-finite vertex positions in exported GLB", async () => {
    await expect(inspectAnimatedGlb(createSkinnedGlb({ position: [Number.NaN, 0, 0], meshSkin: 0 }), false)).rejects.toThrow("POSITION содержит нечисловые координаты");
  });

  it("rejects JOINTS_0 indices outside the skin joint range", async () => {
    const glb = createSkinnedGlb({ meshSkin: 0, jointIndices: [6, 7, 255, 0], weights: [0.25, 0.5, 0.25, 0] });
    await expect(inspectAnimatedGlb(glb, false)).rejects.toThrow("Индекс сустава vertex 0 выходит за диапазон [0, 8)");
  });
});
