import { describe, expect, it } from "vitest";
import { animatedBrowserReportInputSchema } from "../src/animated-3d-assets.js";
import {
  isAcceptedAnimatedMeasurementDuration,
  isAcceptedAnimatedWarmupDuration,
  isAuthorizedAnimatedRequest,
} from "../src/animated-3d-server.js";

describe("защита локального анимационного сервера", () => {
  /** Отклоняет подмену Host для страницы и запросов API. */
  it("принимает только точный Host текущего loopback-сервера", () => {
    expect(isAuthorizedAnimatedRequest("127.0.0.1:4123", undefined, undefined, "127.0.0.1:4123", "http://127.0.0.1:4123", "secret", false)).toBe(true);
    expect(isAuthorizedAnimatedRequest("localhost:4123", undefined, undefined, "127.0.0.1:4123", "http://127.0.0.1:4123", "secret", false)).toBe(false);
  });

  /** Требует точный Origin и непредсказуемый токен на каждом POST-запросе. */
  it("отклоняет отсутствующий или подменённый Origin и неверный токен", () => {
    const host = "127.0.0.1:4123";
    const origin = "http://127.0.0.1:4123";
    const token = "run-secret";
    const expected = [host, origin, token, host, origin, token, true] as const;
    expect(isAuthorizedAnimatedRequest(...expected)).toBe(true);
    expect(isAuthorizedAnimatedRequest(host, undefined, token, host, origin, token, true)).toBe(false);
    expect(isAuthorizedAnimatedRequest(host, "http://localhost:4123", token, host, origin, token, true)).toBe(false);
    expect(isAuthorizedAnimatedRequest(host, origin, "wrong-token", host, origin, token, true)).toBe(false);
    expect(isAuthorizedAnimatedRequest(host, origin, [token, token], host, origin, token, true)).toBe(false);
  });

  /** Не позволяет отчёту заявить менее 1500 кадровых интервалов на любой метод. */
  it("отклоняет короткую выборку и принимает минимально достаточную", () => {
    const counts = animatedBrowserReportInputSchema.shape.frameSampleCount;
    expect(counts.safeParse({ glb: 0, prerender: 1500 }).success).toBe(false);
    expect(counts.safeParse({ glb: 1499, prerender: 1500 }).success).toBe(false);
    expect(counts.safeParse({ glb: 1500, prerender: 1500 }).success).toBe(true);
  });

  /** Проверяет включительные границы прогрева, снятые серверными часами. */
  it("принимает прогрев только от 5000 до 6000 мс включительно", () => {
    expect(isAcceptedAnimatedWarmupDuration(4_999)).toBe(false);
    expect(isAcceptedAnimatedWarmupDuration(5_000)).toBe(true);
    expect(isAcceptedAnimatedWarmupDuration(6_000)).toBe(true);
    expect(isAcceptedAnimatedWarmupDuration(6_001)).toBe(false);
  });

  /** Проверяет включительные границы серверного измерительного окна. */
  it("принимает замер только от 30000 до 31000 мс включительно", () => {
    expect(isAcceptedAnimatedMeasurementDuration(29_999)).toBe(false);
    expect(isAcceptedAnimatedMeasurementDuration(30_000)).toBe(true);
    expect(isAcceptedAnimatedMeasurementDuration(31_000)).toBe(true);
    expect(isAcceptedAnimatedMeasurementDuration(31_001)).toBe(false);
  });
});
