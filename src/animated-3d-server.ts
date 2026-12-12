import { baseStyles, brandMark } from "./ui-kit.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { link, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { ANIMATED_FRAME_P95_ACCEPTANCE_MS, ANIMATED_FRAME_P95_FLOAT_EPSILON_MS, ANIMATED_FRAME_P95_TARGET_MS, ANIMATED_FRAME_P95_TOLERANCE_MS, animatedBrowserReportInputSchema, animatedMeasurementRequestSchema, animatedSha256, isAnimatedFrameP95WithinBudget, validateAnimatedVariantManifest, type AnimatedBrowserReport, type AnimatedMeasurementMethod } from "./animated-3d-assets.js";

/** Параметры локального read-only сервера анимационного стенда. */
export interface AnimatedServerOptions {
  /** Корень уже сформированного Plan-8 пакета. */
  rootDirectory: string;
  /** Порт прослушивания; 0 назначает ОС. */
  port: number;
  /** Источник монотонного времени; используется для детерминированных регрессий. */
  clock?: () => number;
  /** Корень локальной копии Three.js; может быть задан временным набором для регрессий. */
  threeRoot?: string;
}

/** Активный HTTP сервер и его назначенный порт. */
export interface AnimatedServerHandle {
  /** Порт, на котором доступен localhost стенд. */
  port: number;
  /** Закрывает HTTP сервер. */
  close: () => Promise<void>;
}

/** MIME-типы локальных артефактов и модулей Three.js. */
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
};

/** Проверяет длительность пятисекундного прогрева по серверным часам. */
export const isAcceptedAnimatedWarmupDuration = (durationMs: number): boolean => durationMs >= 5_000 && durationMs <= 6_000;

/** Проверяет 30-секундное измерительное окно с допуском на завершение кадра. */
export const isAcceptedAnimatedMeasurementDuration = (durationMs: number): boolean => durationMs >= 30_000 && durationMs <= 31_000;

/** Возвращает текущее монотонное время рабочего процесса Node.js. */
const readMonotonicTime = (): number => performance.now();

/** Сравнивает токен текущего запуска без раннего выхода по отдельным байтам. */
const matchesReportToken = (received: string | string[] | undefined, expected: string): boolean => {
  if (!received || Array.isArray(received)) return false;
  const receivedBytes = Buffer.from(received, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
};

/** Проверяет Host, Origin и токен до обработки защищённого запроса. */
export const isAuthorizedAnimatedRequest = (
  host: string | undefined,
  origin: string | undefined,
  token: string | string[] | undefined,
  expectedHost: string,
  expectedOrigin: string,
  expectedToken: string,
  requireCredentials: boolean,
): boolean => host === expectedHost
  && (origin === undefined ? !requireCredentials : origin === expectedOrigin)
  && (!requireCredentials || matchesReportToken(token, expectedToken));

/** Возвращает безопасный HTML/JS для локального игрового стенда. */
const renderHarnessPage = (reportToken: string): string => `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Сравнение анимации · Ebb Style DNA</title>
<style>
${baseStyles}
main{max-width:1060px;display:grid;grid-template-columns:1fr;gap:16px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.stage{display:grid;place-items:center;background:radial-gradient(ellipse,#344c46,#162e2b);border-radius:10px}
canvas{display:block;width:min(100%,256px);height:auto;aspect-ratio:1/2}
.hero p{margin-block:8px}
#report:empty{display:none}
#metrics{white-space:pre-wrap;max-height:340px;overflow:auto;margin-top:12px}
@media(max-width:700px){main{padding:16px 12px}.grid{gap:8px}section{padding:10px}h3{font-size:.96rem}}
</style>
<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js"}}</script>
</head>
<body>
<header><div>${brandMark}<h1>Ebb Style DNA</h1><span>Стенд анимации</span></div></header>
<main>
<div class="hero">
  <span class="eyebrow">Локальная проверка · lantern-swing</span>
  <h2>Сравните два способа показа анимации</h2>
  <p>Нажмите WIN один раз. Сначала оба варианта проиграются вместе, затем стенд измерит каждый по очереди. Оставьте вкладку открытой на переднем плане до сохранения отчёта.</p>
  <div class="bar"><button class="primary" id="win" disabled>WIN · Начать сравнение</button><span id="status" role="status">Загружаем данные…</span></div>
</div>
<div id="report" class="hint" role="status"></div>
<details id="rawReport" hidden><summary>Показатели и условия проверки</summary><pre id="metrics"></pre></details>
<div class="grid">
  <section><h3>PNG · 48 кадров</h3><div class="stage"><canvas id="sprite" width="512" height="1024" aria-label="Готовые кадры PNG"></canvas></div></section>
  <section><h3>GLB · 3D-модель</h3><div class="stage"><canvas id="model" width="512" height="1024" aria-label="Воспроизведение модели GLB"></canvas></div></section>
</div>
</main>
<script>
function showSetupError(){
  document.getElementById("win").disabled=true;
  document.getElementById("status").textContent="Не удалось запустить стенд. Проверьте локальный сервер и поддержку WebGL 2, затем обновите страницу.";
}
addEventListener("unhandledrejection",showSetupError);
addEventListener("error",showSetupError);
</script>
<script type="module">
import * as THREE from "/vendor/three/build/three.module.js";
import { GLTFLoader } from "/vendor/three/examples/jsm/loaders/GLTFLoader.js";
const manifestResponse=await fetch("/api/manifest");
if(!manifestResponse.ok)throw new Error("Не удалось прочитать manifest Plan-8");
const data=await manifestResponse.json();
const frameP95AcceptanceMs=${ANIMATED_FRAME_P95_ACCEPTANCE_MS},frameP95EpsilonMs=${ANIMATED_FRAME_P95_FLOAT_EPSILON_MS};
const reportToken=${JSON.stringify(reportToken)};
data.lastLoads={};
const button=document.querySelector("#win");
const sprite=document.querySelector("#sprite");
const spriteContext=sprite.getContext("2d");
const canvas=document.querySelector("#model");
const status=document.querySelector("#status");
const reportNode=document.querySelector("#report");
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false});
renderer.setPixelRatio(1);renderer.setSize(512,1024,false);renderer.setClearColor(0x000000,0);
renderer.outputColorSpace=THREE.SRGBColorSpace;
const gl=renderer.getContext();const debugInfo=gl.getExtension("WEBGL_debug_renderer_info");const graphicsBackend=debugInfo?gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)||"unknown";const gpu=/swiftshader|llvmpipe|software/i.test(graphicsBackend)?"unavailable (software renderer)":"reported by WEBGL_debug_renderer_info";
const scene=new THREE.Scene();
scene.background=null;
scene.add(new THREE.HemisphereLight(0xffffff,0x243650,2.0));
const key=new THREE.DirectionalLight(0xffffff,3.0);key.position.set(-2,3,4);scene.add(key);
const camera=new THREE.OrthographicCamera(-0.14,0.14,0.28,-0.28,0.01,100);
const az=THREE.MathUtils.degToRad(22),el=THREE.MathUtils.degToRad(13),target=new THREE.Vector3(0,0.22,0);
camera.position.copy(target).add(new THREE.Vector3(-Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el)).multiplyScalar(2));camera.lookAt(target);
const assetUrl=(path)=>"/assets/"+path.split("/").map(encodeURIComponent).join("/");
const loadModel=()=>new Promise((resolve,reject)=>new GLTFLoader().load(assetUrl(data.manifest.artifacts.animatedGlb.path),resolve,undefined,reject));
const loadImage=(path)=>new Promise(async(resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=assetUrl(path);try{await image.decode();resolve(image)}catch(error){reject(error)}});
let loaded=false,eventTimestamp=0,frameIndex=0,lastRenderedFrame=-1,lastRenderedGlbFrame=-1,images=[],mixer=null,rafSamples={glb:[],prerender:[]},glbP95=0;
const p95=(values)=>{if(!values.length)return 0;const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.ceil(0.95*sorted.length)-1]||0};
const displayMs=(value)=>Math.round(value*100)/100;
const renderFrame=(method,now)=>{const cycle=Math.max(0,(now-eventTimestamp)/1000%data.manifest.animation.durationSeconds);frameIndex=Math.floor(cycle*data.manifest.animation.fps)%images.length;if(method==="glb"){if(frameIndex!==lastRenderedGlbFrame){mixer.setTime(cycle);renderer.render(scene,camera);lastRenderedGlbFrame=frameIndex}}else if(frameIndex!==lastRenderedFrame){spriteContext.clearRect(0,0,sprite.width,sprite.height);spriteContext.drawImage(images[frameIndex],0,0,sprite.width,sprite.height);lastRenderedFrame=frameIndex}};
const apiPost=async(path,method)=>{const response=await fetch(path,{method:"POST",headers:{"content-type":"application/json","x-ebb-report-token":reportToken},body:JSON.stringify({method})});const result=await response.json();if(!response.ok)throw new Error(result.error||"Ошибка проверки измерения");return result};
const preview=async()=>{const endsAt=performance.now()+data.manifest.animation.durationSeconds*1000;await new Promise((resolve,reject)=>{const tick=(now)=>{try{renderFrame("glb",now);renderFrame("prerender",now);if(now>=endsAt){resolve();return}requestAnimationFrame(tick)}catch(error){reject(error)}};requestAnimationFrame(tick)})};
const measure=async(method)=>{await apiPost("/api/measurement/warmup/start",method);status.textContent="Прогрев "+method+" · 5 секунд…";const warmupStarted=performance.now();while(performance.now()-warmupStarted<5000){renderFrame(method,performance.now());await new Promise((resolve)=>requestAnimationFrame(resolve))}await apiPost("/api/measurement/start",method);status.textContent="Измерение "+method+" · 30 секунд…";rafSamples[method]=[];let previous=0;const started=performance.now();await new Promise((resolve,reject)=>{const tick=(now)=>{try{renderFrame(method,now);if(previous>0)rafSamples[method].push(now-previous);previous=now;if(now-started>=30000){resolve();return}requestAnimationFrame(tick)}catch(error){reject(error)}};requestAnimationFrame(tick)});const result=await apiPost("/api/measurement/finish",method);if(typeof result.durationMs!=="number")throw new Error("Сервер не вернул длительность измерения");if(rafSamples[method].length<1500)throw new Error("Недостаточно кадровых интервалов для "+method);return p95(rafSamples[method])};
const saveReport=async()=>{
  button.disabled=true;
  const glbFrameP95=glbP95,prerenderFrameP95=p95(rafSamples.prerender),glbLoadMs=data.lastLoads.glb,prerenderLoadMs=data.lastLoads.prerender;
  const glbPayload=data.payload.glb,prerenderPayload=data.payload.prerender,totalPayload=glbPayload+prerenderPayload;
  const budget=(load,payload,frameP95)=>({load:load<=2000,frameP95:frameP95<=frameP95AcceptanceMs+frameP95EpsilonMs,payload:payload<=20*1024*1024});
  const budgets={glb:budget(glbLoadMs,glbPayload,glbFrameP95),prerender:budget(prerenderLoadMs,prerenderPayload,prerenderFrameP95),totalPayload:totalPayload<=20*1024*1024};
  const blockReasons=[];
  if(!budgets.glb.load)blockReasons.push("Загрузка GLB "+glbLoadMs.toFixed(2)+" мс превышает лимит 2000 мс.");
  if(!budgets.prerender.load)blockReasons.push("Загрузка PNG "+prerenderLoadMs.toFixed(2)+" мс превышает лимит 2000 мс.");
  if(!budgets.glb.frameP95)blockReasons.push("p95 requestAnimationFrame GLB "+displayMs(glbFrameP95).toFixed(2)+" мс превышает приёмочный предел "+frameP95AcceptanceMs.toFixed(1)+" мс (целевой "+${ANIMATED_FRAME_P95_TARGET_MS.toFixed(1)}+" мс + допуск "+${ANIMATED_FRAME_P95_TOLERANCE_MS.toFixed(1)}+" мс) при изолированном измерении ("+graphicsBackend+").");
  if(!budgets.prerender.frameP95)blockReasons.push("p95 requestAnimationFrame PNG "+displayMs(prerenderFrameP95).toFixed(2)+" мс превышает приёмочный предел "+frameP95AcceptanceMs.toFixed(1)+" мс (целевой "+${ANIMATED_FRAME_P95_TARGET_MS.toFixed(1)}+" мс + допуск "+${ANIMATED_FRAME_P95_TOLERANCE_MS.toFixed(1)}+" мс) при изолированном измерении ("+graphicsBackend+").");
  if(!budgets.glb.payload)blockReasons.push("GLB payload "+glbPayload+" байт превышает лимит 20 MiB.");
  if(!budgets.prerender.payload)blockReasons.push("PNG payload "+prerenderPayload+" байт превышает лимит 20 MiB.");
  if(!budgets.totalPayload)blockReasons.push("Суммарный payload "+totalPayload+" байт превышает лимит 20 MiB.");
  const report={schemaVersion:"1.1",event:"WIN",userAgent:navigator.userAgent,platform:navigator.platform||"unknown",hostOs:data.host.os,hostOsRelease:data.host.release,hostArchitecture:data.host.architecture,hostCpuModel:data.host.cpuModel,viewport:{width:innerWidth,height:innerHeight},cpuCores:navigator.hardwareConcurrency||1,methods:{glb:{loadMs:glbLoadMs,payloadBytes:glbPayload,p95FrameMs:glbFrameP95},prerender:{loadMs:prerenderLoadMs,payloadBytes:prerenderPayload,p95FrameMs:prerenderFrameP95}},frameSampleCount:{glb:rafSamples.glb.length,prerender:rafSamples.prerender.length},assetPayloadBytes:totalPayload,harnessPayloadBytes:data.harnessPayloadBytes,gpu,graphicsBackend,budgets,blockReasons,recordedAt:new Date().toISOString()};
  const response=await fetch("/api/report",{method:"POST",headers:{"content-type":"application/json","x-ebb-report-token":reportToken},body:JSON.stringify(report)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||"Не удалось сохранить отчёт");
  reportNode.textContent="Отчёт сохранён. p95 GLB "+displayMs(glbFrameP95).toFixed(2)+" мс; PNG "+displayMs(prerenderFrameP95).toFixed(2)+" мс.";status.textContent=blockReasons.length?"Есть превышения. "+blockReasons.join(" "):"Проверка завершена. Все показатели в пределах лимитов.";
  document.getElementById("metrics").textContent=JSON.stringify(report,null,2);
  document.getElementById("rawReport").hidden=false
};
button.addEventListener("click",async()=>{if(loaded){button.disabled=true;status.textContent="Обе ветки уже измерены для этого WIN события.";return}button.disabled=true;const eventStart=performance.now();status.textContent="Событие WIN: загружаю и декодирую обе ветки…";const afterPaint=()=>new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const modelPromise=loadModel().then(async(gltf)=>{scene.add(gltf.scene);mixer=new THREE.AnimationMixer(gltf.scene);const clip=gltf.animations.find((item)=>item.name===data.manifest.animation.clipName);if(!clip)throw new Error("GLB не содержит lantern-swing");mixer.clipAction(clip).setLoop(THREE.LoopRepeat,Infinity).play();mixer.setTime(Math.max(0,(performance.now()-eventStart)/1000)%data.manifest.animation.durationSeconds);renderer.render(scene,camera);await afterPaint();data.lastLoads.glb=performance.now()-eventStart;return gltf});const framePromises=data.manifest.artifacts.frames.map((artifact)=>loadImage(artifact.path));const firstImagePromise=framePromises[0].then(async(firstImage)=>{images[0]=firstImage;frameIndex=0;lastRenderedFrame=0;spriteContext.drawImage(firstImage,0,0,sprite.width,sprite.height);await afterPaint();data.lastLoads.prerender=performance.now()-eventStart;return firstImage});const imagePromise=Promise.all(framePromises).then((decodedImages)=>{images=decodedImages;return decodedImages});try{await Promise.all([modelPromise,firstImagePromise,imagePromise]);loaded=true;eventTimestamp=eventStart;status.textContent="Показываем один цикл. Затем начнутся измерения.";await preview();glbP95=await measure("glb");const prerenderP95=await measure("prerender");await saveReport(glbP95,prerenderP95)}catch(error){button.disabled=true;status.textContent="Проверка прервана. Проверьте файлы и перезапустите стенд. "+String(error)}});
button.disabled=false;status.textContent="Можно начать сравнение.";
</script>
</body>
</html>`;

/** Передаёт безопасную диагностическую ошибку в JSON. */
const sendJson = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(`${JSON.stringify(value)}\n`);
};

/** Проверяет файл для локальной раздачи и исключает traversal/symlink выходы. */
const safeFile = async (root: string, pathname: string): Promise<string> => {
  if (isAbsolute(pathname) || pathname.split(/[\\/]/u).includes("..")) throw new Error("Небезопасный путь запроса");
  const resolvedRoot = await realpath(root);
  const file = resolve(resolvedRoot, pathname);
  const relativePath = relative(resolvedRoot, file);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error("Путь запроса выходит из каталога пакета");
  const resolvedFile = await realpath(file);
  const actualRelative = relative(resolvedRoot, resolvedFile);
  if (actualRelative === ".." || actualRelative.startsWith(`..${sep}`) || isAbsolute(actualRelative)) throw new Error("Файл разрешается вне каталога пакета");
  return resolvedFile;
};

/** Читает ограниченное JSON тело POST отчёта. */
const readJsonBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > 1024 * 1024) throw new Error("Отчёт браузера превышает лимит 1 MiB");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
};

/** Создаёт loopback HTTP сервер локальной проверки GLB/PNG Plan-8. */
export const startAnimated3dServer = async (options: AnimatedServerOptions): Promise<AnimatedServerHandle> => {
  const root = resolve(options.rootDirectory);
  const manifestPath = resolve(root, "manifest.json");
  const manifest = await validateAnimatedVariantManifest(manifestPath, { allowHistoricalBrowserReport: true });
  const reportToken = randomBytes(32).toString("base64url");
  const monotonicNow = options.clock ?? readMonotonicTime;
  const page = renderHarnessPage(reportToken);
  /** Three.js в checkout либо рядом с CLI внутри автономного runtime bundle. */
  const moduleThreeRoot = fileURLToPath(new URL("../node_modules/three", import.meta.url));
  /** Путь Three.js можно подменить тестовой копией; по умолчанию он не зависит от cwd. */
  const threeRoot = resolve(options.threeRoot ?? moduleThreeRoot);
  const loaderPath = await safeFile(threeRoot, "examples/jsm/loaders/GLTFLoader.js");
  const threeModulePath = await safeFile(threeRoot, "build/three.module.js");
  const helperPath = await safeFile(threeRoot, "examples/jsm/utils/BufferGeometryUtils.js");
  const harnessPayloadBytes = Buffer.byteLength(page) + (await Promise.all([loaderPath, threeModulePath, helperPath].map(/** Обрабатывает значение текущего шага. */ async (path) => (await stat(path)).size))).reduce(/** Обрабатывает значение текущего шага. */ (sum, size) => sum + size, 0);
  const payload = {
    glb: manifest.artifacts.animatedGlb.bytes,
    prerender: manifest.artifacts.frames.reduce(/** Обрабатывает значение текущего шага. */ (sum, frame) => sum + frame.bytes, 0),
  };
  const host = { os: platform(), release: release(), architecture: arch(), cpuModel: cpus()[0]?.model ?? "unknown" };
  let expectedHost = "";
  let expectedOrigin = "";
  const measurements = new Map<AnimatedMeasurementMethod, {
    /** Монотонная отметка начала пятисекундного прогрева. */
    warmupStartedAt?: number;
    /** Монотонная отметка начала изолированного RAF-замера. */
    startedAt?: number;
    /** Длительность принятого замера по серверным часам. */
    durationMs?: number;
  }>();
  let reportSaved = false;
  let reportSaving = false;
  const server: Server = createServer(/** Обрабатывает значение текущего шага. */ async (request, response) => {
    try {
      const isPost = request.method === "POST";
      const origin = request.headers.origin;
      if (!isAuthorizedAnimatedRequest(request.headers.host, origin, isPost ? request.headers["x-ebb-report-token"] : undefined, expectedHost, expectedOrigin, reportToken, isPost)) {
        const status = request.headers.host !== expectedHost ? 421 : 403;
        sendJson(response, status, { error: status === 421 ? "Запрос должен использовать точный loopback Host этого сервера" : "Запрос пришёл с другого origin или не имеет токена текущего запуска" });
        return;
      }
      const requestUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
      if (request.method === "GET" && requestUrl.pathname === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'" });
        response.end(page);
        return;
      }
      if (request.method === "GET" && requestUrl.pathname === "/api/manifest") {
        sendJson(response, 200, { manifest, payload, harnessPayloadBytes, host });
        return;
      }
      if (request.method === "GET" && requestUrl.pathname.startsWith("/assets/")) {
        const path = await safeFile(root, decodeURIComponent(requestUrl.pathname.slice("/assets/".length)));
        const extension = extname(path);
        const type = contentTypes[extension];
        if (!type) {
          sendJson(response, 415, { error: "Тип артефакта не поддерживается" });
          return;
        }
        response.writeHead(200, { "content-type": type, "content-length": (await stat(path)).size, "cache-control": "no-store" });
        response.end(await readFile(path));
        return;
      }
      if (request.method === "GET" && requestUrl.pathname.startsWith("/vendor/three/")) {
        const path = await safeFile(threeRoot, decodeURIComponent(requestUrl.pathname.slice("/vendor/three/".length)));
        const type = contentTypes[extname(path)];
        if (type !== "text/javascript; charset=utf-8") {
          sendJson(response, 415, { error: "Запрошен файл, не являющийся JavaScript модулем" });
          return;
        }
        response.writeHead(200, { "content-type": type, "content-length": (await stat(path)).size, "cache-control": "public, max-age=3600" });
        response.end(await readFile(path));
        return;
      }
      if (request.method === "POST" && requestUrl.pathname.startsWith("/api/measurement/")) {
        const { method } = animatedMeasurementRequestSchema.parse(await readJsonBody(request));
        const now = monotonicNow();
        const state = measurements.get(method);
        if (requestUrl.pathname === "/api/measurement/warmup/start") {
          if (state) throw new Error(`Измерение ${method} уже начато`);
          measurements.set(method, { warmupStartedAt: now });
          sendJson(response, 200, { started: true });
          return;
        }
        if (requestUrl.pathname === "/api/measurement/start") {
          if (state?.warmupStartedAt === undefined || state.startedAt !== undefined || !isAcceptedAnimatedWarmupDuration(now - state.warmupStartedAt)) {
            throw new Error("Сервер отклонил прогрев: ожидалось окно 5000–6000 мс");
          }
          state.startedAt = now;
          sendJson(response, 200, { started: true });
          return;
        }
        if (requestUrl.pathname === "/api/measurement/finish") {
          if (state?.startedAt === undefined || state.durationMs !== undefined) throw new Error(`Измерение ${method} не готово к завершению`);
          state.durationMs = now - state.startedAt;
          if (!isAcceptedAnimatedMeasurementDuration(state.durationMs)) {
            measurements.delete(method);
            throw new Error("Сервер отклонил измерение: ожидалось окно 30000–31000 мс");
          }
          sendJson(response, 200, { durationMs: Math.round(state.durationMs * 100) / 100 });
          return;
        }
        sendJson(response, 404, { error: "Маршрут измерения не найден" });
        return;
      }
      if (request.method === "POST" && requestUrl.pathname === "/api/report") {
        if (reportSaved || reportSaving) throw new Error("Отчёт этого прогона уже сохранён или сохраняется");
        for (const method of ["glb", "prerender"] as const) {
          if (!measurements.get(method)?.durationMs) throw new Error(`Сервер не подтвердил завершение замера ${method}`);
        }
        reportSaving = true;
        try {
        const input = animatedBrowserReportInputSchema.parse(await readJsonBody(request));
        const report: AnimatedBrowserReport = { ...input, measurementDurationMs: { glb: measurements.get("glb")!.durationMs!, prerender: measurements.get("prerender")!.durationMs! } };
        const expected = {
          glb: { load: report.methods.glb.loadMs <= 2000, frameP95: isAnimatedFrameP95WithinBudget(report.methods.glb.p95FrameMs), payload: report.methods.glb.payloadBytes <= 20 * 1024 * 1024 },
          prerender: { load: report.methods.prerender.loadMs <= 2000, frameP95: isAnimatedFrameP95WithinBudget(report.methods.prerender.p95FrameMs), payload: report.methods.prerender.payloadBytes <= 20 * 1024 * 1024 },
          totalPayload: report.assetPayloadBytes <= 20 * 1024 * 1024,
        };
        if (JSON.stringify(expected) !== JSON.stringify(report.budgets)) throw new Error("Отчёт браузера передал budget статусы, не совпадающие с измерениями");
        const expectedBlockReasons = [
          ...(expected.glb.load ? [] : [`Загрузка GLB ${report.methods.glb.loadMs.toFixed(2)} мс превышает лимит 2000 мс.`]),
          ...(expected.prerender.load ? [] : [`Загрузка PNG ${report.methods.prerender.loadMs.toFixed(2)} мс превышает лимит 2000 мс.`]),
          ...(expected.glb.frameP95 ? [] : [`p95 requestAnimationFrame GLB ${report.methods.glb.p95FrameMs.toFixed(2)} мс превышает приёмочный предел ${ANIMATED_FRAME_P95_ACCEPTANCE_MS.toFixed(1)} мс (целевой ${ANIMATED_FRAME_P95_TARGET_MS.toFixed(1)} мс + допуск ${ANIMATED_FRAME_P95_TOLERANCE_MS.toFixed(1)} мс) при изолированном измерении (${report.graphicsBackend}).`]),
          ...(expected.prerender.frameP95 ? [] : [`p95 requestAnimationFrame PNG ${report.methods.prerender.p95FrameMs.toFixed(2)} мс превышает приёмочный предел ${ANIMATED_FRAME_P95_ACCEPTANCE_MS.toFixed(1)} мс (целевой ${ANIMATED_FRAME_P95_TARGET_MS.toFixed(1)} мс + допуск ${ANIMATED_FRAME_P95_TOLERANCE_MS.toFixed(1)} мс) при изолированном измерении (${report.graphicsBackend}).`]),
          ...(expected.glb.payload ? [] : [`GLB payload ${report.methods.glb.payloadBytes} байт превышает лимит 20 MiB.`]),
          ...(expected.prerender.payload ? [] : [`PNG payload ${report.methods.prerender.payloadBytes} байт превышает лимит 20 MiB.`]),
          ...(expected.totalPayload ? [] : [`Суммарный payload ${report.assetPayloadBytes} байт превышает лимит 20 MiB.`]),
        ];
        if (JSON.stringify(expectedBlockReasons) !== JSON.stringify(report.blockReasons)) throw new Error("Отчёт браузера не содержит точные причины всех проваленных бюджетов");
        const currentManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
        const reportText = `${JSON.stringify(report, null, 2)}\n`;
        const reportFileName = currentManifest.browserReport === undefined
          ? "browser-report.json"
          : `browser-report-${randomBytes(8).toString("hex")}.json`;
        const reportPath = resolve(root, reportFileName);
        const temporaryReportPath = resolve(root, `.${reportFileName}.${randomBytes(8).toString("hex")}.tmp`);
        const temporaryManifestPath = resolve(root, `.manifest.${randomBytes(8).toString("hex")}.tmp`);
        let reportLinked = false;
        try {
          currentManifest.browserReport = { path: reportFileName, sha256: animatedSha256(reportText), bytes: Buffer.byteLength(reportText) };
          await writeFile(temporaryReportPath, reportText, { flag: "wx" });
          await link(temporaryReportPath, reportPath);
          reportLinked = true;
          await unlink(temporaryReportPath);
          await writeFile(temporaryManifestPath, `${JSON.stringify(currentManifest, null, 2)}\n`, { flag: "wx" });
          const { rename } = await import("node:fs/promises");
          await rename(temporaryManifestPath, manifestPath);
          reportSaved = true;
        } catch (error) {
          await Promise.all([
            /** Удаляет только временный файл текущего запроса, если он ещё существует. */
            unlink(temporaryReportPath).catch(/** Игнорирует отсутствие временного файла отчёта. */ () => undefined),
            /** Удаляет только временный манифест текущего запроса, если он ещё существует. */
            unlink(temporaryManifestPath).catch(/** Игнорирует отсутствие временного манифеста. */ () => undefined),
            ...(reportLinked ? [unlink(reportPath).catch(/** Игнорирует отсутствие созданной ссылки на отчёт. */ () => undefined)] : []),
          ]);
          throw error;
        }
        sendJson(response, 201, { saved: true, sha256: animatedSha256(reportText) });
        return;
        } finally {
          if (!reportSaved) reportSaving = false;
        }
      }
      sendJson(response, 404, { error: "Страница не найдена" });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await new Promise<void>(/** Обрабатывает значение текущего шага. */ (resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(options.port, "127.0.0.1", resolvePromise);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Не удалось получить loopback порт анимационного стенда");
  expectedHost = `127.0.0.1:${address.port}`;
  expectedOrigin = `http://${expectedHost}`;
  return {
    port: address.port,
    close: /** Обрабатывает значение текущего шага. */ () => new Promise<void>(/** Обрабатывает значение текущего шага. */ (resolvePromise, rejectPromise) => server.close(/** Обрабатывает значение текущего шага. */ (error) => error ? rejectPromise(error) : resolvePromise())),
  };
};
