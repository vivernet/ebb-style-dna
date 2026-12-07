import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { arch, cpus, platform, release } from "node:os";
import { ANIMATED_FRAME_P95_ACCEPTANCE_MS, ANIMATED_FRAME_P95_FLOAT_EPSILON_MS, ANIMATED_FRAME_P95_TARGET_MS, ANIMATED_FRAME_P95_TOLERANCE_MS, animatedBrowserReportSchema, animatedSha256, isAnimatedFrameP95WithinBudget, validateAnimatedVariantManifest, type AnimatedBrowserReport } from "./animated-3d-assets.js";

/** Параметры локального read-only сервера анимационного стенда. */
export interface AnimatedServerOptions {
  /** Корень уже сформированного Plan-8 пакета. */
  rootDirectory: string;
  /** Порт прослушивания; 0 назначает ОС. */
  port: number;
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

/** Возвращает безопасный HTML/JS для локального игрового стенда. */
const renderHarnessPage = (): string => `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Plan-8 · анимационный слот</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#111720;color:#ecf0f3;font:15px/1.45 system-ui,sans-serif}header,main{max-width:1180px;margin:auto;padding:18px}header{display:flex;align-items:center;justify-content:space-between;gap:14px}h1{font-size:21px;margin:0}button{border:0;border-radius:8px;padding:12px 22px;background:#d49b44;color:#10151d;font:700 16px system-ui;cursor:pointer}button:disabled{opacity:.5;cursor:wait}.badge{color:#ffd27c}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.panel{background:#202b38;border:1px solid #3c4b5c;border-radius:12px;padding:12px;min-width:0}.panel h2{font-size:16px;margin:0 0 8px}.stage{width:min(100%,256px);aspect-ratio:1/2;margin:auto;background-color:#080c11;background-image:linear-gradient(45deg,#26313c 25%,transparent 25%),linear-gradient(-45deg,#26313c 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#26313c 75%),linear-gradient(-45deg,transparent 75%,#26313c 75%);background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0;overflow:hidden}.stage img,.stage canvas{display:block;width:100%;height:100%;object-fit:contain}.status{white-space:pre-wrap;background:#202b38;border-radius:8px;padding:12px;margin:14px 0;font:13px/1.5 ui-monospace,monospace}.small{color:#aebdcb;font-size:12px}.summary{display:flex;gap:12px;align-items:center}.report{color:#9ed7ae}@media(max-width:700px){.grid{grid-template-columns:1fr}header{align-items:flex-start;flex-direction:column}}
</style>
<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js"}}</script>
</head>
<body>
<header><div><h1>Plan-8 · локальный слот</h1><div class="small">Одно событие WIN запускает два способа показа клипа lantern-swing.</div></div><div class="summary"><button id="win" disabled>WIN</button><span class="badge">Stake Engine: отложено</span></div></header>
<main><div class="grid"><section class="panel"><h2>Пререндер · 48 кадров PNG</h2><div class="stage"><canvas id="sprite" width="512" height="1024" aria-label="Пререндеренная анимация"></canvas></div></section><section class="panel"><h2>GLB · воспроизведение в браузере</h2><div class="stage"><canvas id="model" width="512" height="1024"></canvas></div></section></div><pre id="status" class="status">Загрузка манифеста…</pre><div id="report" class="small report"></div></main>
<script type="module">
import * as THREE from "/vendor/three/build/three.module.js";
import { GLTFLoader } from "/vendor/three/examples/jsm/loaders/GLTFLoader.js";
const manifestResponse=await fetch("/api/manifest");
if(!manifestResponse.ok)throw new Error("Не удалось прочитать manifest Plan-8");
const data=await manifestResponse.json();
const frameP95AcceptanceMs=${ANIMATED_FRAME_P95_ACCEPTANCE_MS},frameP95EpsilonMs=${ANIMATED_FRAME_P95_FLOAT_EPSILON_MS};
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
let loaded=false,eventTimestamp=0,previewUntil=0,frameIndex=0,lastRenderedFrame=-1,lastRenderedGlbFrame=-1,images=[],mixer=null,rafPrevious=0,rafSamples={glb:[],prerender:[]},rafStartedAt=0,measurementMode="preview",glbP95=0;
const p95=(values)=>{if(!values.length)return 0;const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.ceil(0.95*sorted.length)-1]||0};
const displayMs=(value)=>Math.round(value*100)/100;
const draw=(now)=>{if(!loaded)return;const elapsed=(now-eventTimestamp)/1000;const cycle=Math.max(0,elapsed%data.manifest.animation.durationSeconds);frameIndex=Math.floor(cycle*data.manifest.animation.fps)%images.length;const showPngFrame=()=>{if(frameIndex!==lastRenderedFrame){spriteContext.clearRect(0,0,sprite.width,sprite.height);spriteContext.drawImage(images[frameIndex],0,0,sprite.width,sprite.height);lastRenderedFrame=frameIndex}};const showGlbFrame=()=>{if(frameIndex!==lastRenderedGlbFrame){mixer.setTime(cycle);renderer.render(scene,camera);lastRenderedGlbFrame=frameIndex}};if(measurementMode==="preview"){showGlbFrame();showPngFrame();if(now>=previewUntil){measurementMode="glb";rafPrevious=now;rafStartedAt=now+5000;requestAnimationFrame(draw);return}requestAnimationFrame(draw);return}if(measurementMode==="glb")showGlbFrame();else showPngFrame();if(now>=rafStartedAt){if(rafPrevious<rafStartedAt)rafPrevious=now;else if(now>rafPrevious)rafSamples[measurementMode].push(now-rafPrevious)}rafPrevious=now;if(now-rafStartedAt>=30000){if(measurementMode==="glb"){glbP95=p95(rafSamples.glb);measurementMode="prerender";rafPrevious=now;rafStartedAt=now+5000;requestAnimationFrame(draw);return}void saveReport();return}requestAnimationFrame(draw)};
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
  const report={schemaVersion:"1.0",event:"WIN",userAgent:navigator.userAgent,platform:navigator.platform||"unknown",hostOs:data.host.os,hostOsRelease:data.host.release,hostArchitecture:data.host.architecture,hostCpuModel:data.host.cpuModel,viewport:{width:innerWidth,height:innerHeight},cpuCores:navigator.hardwareConcurrency||1,methods:{glb:{loadMs:glbLoadMs,payloadBytes:glbPayload,p95FrameMs:glbFrameP95},prerender:{loadMs:prerenderLoadMs,payloadBytes:prerenderPayload,p95FrameMs:prerenderFrameP95}},frameSampleCount:{glb:rafSamples.glb.length,prerender:rafSamples.prerender.length},assetPayloadBytes:totalPayload,harnessPayloadBytes:data.harnessPayloadBytes,gpu,graphicsBackend,budgets,blockReasons,recordedAt:new Date().toISOString()};
  const response=await fetch("/api/report",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(report)});
  const result=await response.json();if(!response.ok)throw new Error(result.error||"Не удалось сохранить отчёт");
  reportNode.textContent="Отчёт сохранён. p95 GLB "+displayMs(glbFrameP95).toFixed(2)+" мс; PNG "+displayMs(prerenderFrameP95).toFixed(2)+" мс.";status.textContent=JSON.stringify(report,null,2);button.disabled=false
};
button.addEventListener("click",async()=>{if(loaded){button.disabled=true;status.textContent="Обе ветки уже измерены для этого WIN события.";return}button.disabled=true;const eventStart=performance.now();status.textContent="Событие WIN: загружаю и декодирую обе ветки…";const afterPaint=()=>new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const modelPromise=loadModel().then(async(gltf)=>{scene.add(gltf.scene);mixer=new THREE.AnimationMixer(gltf.scene);const clip=gltf.animations.find((item)=>item.name===data.manifest.animation.clipName);if(!clip)throw new Error("GLB не содержит lantern-swing");mixer.clipAction(clip).setLoop(THREE.LoopRepeat,Infinity).play();mixer.setTime(Math.max(0,(performance.now()-eventStart)/1000)%data.manifest.animation.durationSeconds);renderer.render(scene,camera);await afterPaint();data.lastLoads.glb=performance.now()-eventStart;return gltf});const framePromises=data.manifest.artifacts.frames.map((artifact)=>loadImage(artifact.path));const firstImagePromise=framePromises[0].then(async(firstImage)=>{images[0]=firstImage;frameIndex=0;lastRenderedFrame=0;spriteContext.drawImage(firstImage,0,0,sprite.width,sprite.height);await afterPaint();data.lastLoads.prerender=performance.now()-eventStart;return firstImage});const imagePromise=Promise.all(framePromises).then((decodedImages)=>{images=decodedImages;return decodedImages});try{await Promise.all([modelPromise,firstImagePromise,imagePromise]);loaded=true;eventTimestamp=eventStart;previewUntil=performance.now()+data.manifest.animation.durationSeconds*1000;measurementMode="preview";rafSamples={glb:[],prerender:[]};status.textContent="Обе ветки показаны от одного WIN timestamp; синхронный предпросмотр длится один полный цикл, затем начинаются изолированные замеры.";requestAnimationFrame(draw)}catch(error){button.disabled=false;status.textContent=String(error)}});
button.disabled=false;status.textContent="Готов к событию WIN.";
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
  const manifest = await validateAnimatedVariantManifest(manifestPath);
  const page = renderHarnessPage();
  const threeRoot = resolve(process.cwd(), "node_modules/three");
  const loaderPath = await safeFile(threeRoot, "examples/jsm/loaders/GLTFLoader.js");
  const threeModulePath = await safeFile(threeRoot, "build/three.module.js");
  const helperPath = await safeFile(threeRoot, "examples/jsm/utils/BufferGeometryUtils.js");
  const harnessPayloadBytes = Buffer.byteLength(page) + (await Promise.all([loaderPath, threeModulePath, helperPath].map(/** Обрабатывает значение текущего шага. */ async (path) => (await stat(path)).size))).reduce(/** Обрабатывает значение текущего шага. */ (sum, size) => sum + size, 0);
  const payload = {
    glb: manifest.artifacts.animatedGlb.bytes,
    prerender: manifest.artifacts.frames.reduce(/** Обрабатывает значение текущего шага. */ (sum, frame) => sum + frame.bytes, 0),
  };
  const host = { os: platform(), release: release(), architecture: arch(), cpuModel: cpus()[0]?.model ?? "unknown" };
  const server: Server = createServer(/** Обрабатывает значение текущего шага. */ async (request, response) => {
    try {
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
      if (request.method === "POST" && requestUrl.pathname === "/api/report") {
        const origin = request.headers.origin;
        if (origin && new URL(origin).host !== request.headers.host) throw new Error("Запрос отчёта пришёл с другого origin");
        const report: AnimatedBrowserReport = animatedBrowserReportSchema.parse(await readJsonBody(request));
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
        const reportPath = resolve(root, "browser-report.json");
        const reportText = `${JSON.stringify(report, null, 2)}\n`;
        await writeFile(reportPath, reportText, { flag: "wx" });
        const currentManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
        currentManifest.browserReport = { path: "browser-report.json", sha256: animatedSha256(reportText), bytes: Buffer.byteLength(reportText) };
        const temporaryManifestPath = resolve(root, ".manifest.tmp");
        await writeFile(temporaryManifestPath, `${JSON.stringify(currentManifest, null, 2)}\n`, { flag: "wx" });
        const { rename } = await import("node:fs/promises");
        await rename(temporaryManifestPath, manifestPath);
        sendJson(response, 201, { saved: true, sha256: animatedSha256(reportText) });
        return;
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
  return {
    port: address.port,
    close: /** Обрабатывает значение текущего шага. */ () => new Promise<void>(/** Обрабатывает значение текущего шага. */ (resolvePromise, rejectPromise) => server.close(/** Обрабатывает значение текущего шага. */ (error) => error ? rejectPromise(error) : resolvePromise())),
  };
};
