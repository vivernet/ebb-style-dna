import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorStore } from "../src/editor-store.js";
import { createStudio } from "../src/studio.js";
import { visualFindings } from "../src/studio-analysis.js";

let dir: string;
let store: EditorStore;
let images: string[];
const key = vi.fn();
const provider = vi.fn();
let studio: ReturnType<typeof createStudio>;
const frame = { frame: 1, subject: 1, silhouette:"1", proportions:"0", contour:"2", light:"3", material:"1", detail:"0", composition:"2" };
const answer = { frames:[frame,{...frame, frame:2, subject:2, contour:"3", light:"0"}] };

beforeEach(/** Готовит две разные картинки и закрывает доступ к сети. */ async () => {
  dir=await mkdtemp(join(tmpdir(),"studio-"));
  store=new EditorStore(dir);
  key.mockReset().mockResolvedValue("mock-secret");
  provider.mockReset().mockResolvedValue(Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]}]}));
  vi.stubGlobal("fetch",provider);
  studio=createStudio(store,key);
  images=[];
  for(const background of ["#882211","#892310"]){
    images.push((await sharp({create:{width:42,height:40,channels:3,background}}).withMetadata().png().toBuffer()).toString("base64"));
  }
});
afterEach(/** Удаляет только изолированную базу теста. */ async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  store.close();
  await rm(dir,{recursive:true,force:true});
});

/** Две игры с раздельными правами и источниками. */
function collection(external=true){
  return {origin:"private-first",usageTerms:"private-terms",consent:true,references:[
    {dataBase64:images[0],external:true},
    {dataBase64:images[1],origin:"private-second",usageTerms:"local-override",external},
  ]};
}
/** Идентификатор серверного просмотра. */
async function inspect(external=true){
  const preview=await studio("inspect",collection(external));
  if(!("id" in preview))throw Error("Нет просмотра");
  expect(preview.external).toBe(external);
  expect(preview.findings.map(/** Вид измерения. */ f=>f.kind)).toEqual(Array(5).fill("metric"));
  expect(JSON.stringify(preview)).not.toContain("private");
  return {id:preview.id,confirmTransfer:true,confirmCost:true,images};
}

it("блокирует неподходящие наборы до обращения к провайдеру", /** Проверяет границы анализа. */ async () => {
  const valid=collection();
  for(const input of [{...valid,consent:false},{...valid,origin:" "},{...valid,references:valid.references.slice(1)},
    {...valid,references:[valid.references[0],valid.references[0]]},{...valid,references:[valid.references[0],{dataBase64:"AAAA"}]}]){
    await expect(studio("inspect",input)).rejects.toThrow();
  }
  await expect(studio("vision",await inspect(false))).rejects.toThrow(/каждого/);
  const request=await inspect();
  for(const change of [{confirmCost:false},{confirmTransfer:false},{images:[...images].reverse()}]){
    await expect(studio("vision",{...request,...change})).rejects.toThrow();
  }
  expect(key).not.toHaveBeenCalled();
  key.mockResolvedValueOnce("");
  await expect(studio("vision",request)).rejects.toThrow(/ключ/);
  vi.useFakeTimers();
  vi.advanceTimersByTime(3601000);
  await expect(studio("vision",request)).rejects.toThrow(/истёк/);
  expect(provider).not.toHaveBeenCalled();
  expect(store.listStyles()).toEqual([]);
});

it("проверяет кадры, источник, согласие и защиту от повтора", /** Сверяет фактическое тело запроса и запись в SQLite. */ async () => {
  const request=await inspect();
  const running=studio("vision",request);
  await expect(studio("vision",request)).rejects.toThrow(/выполняется/);
  await running;
  await expect(studio("vision",request)).rejects.toThrow(/отправлялся/);
  expect(provider).toHaveBeenCalledTimes(1);
  const [url,options]=provider.mock.calls[0]!;
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(options.body).not.toMatch(/private|mock-secret|local-override/);
  const sent=JSON.parse(options.body);
  expect(sent.store).toBe(false);
  expect(sent.input[0].content).toHaveLength(3);
  for(const data of sent.input[0].content.slice(1)){
    const info=await sharp(Buffer.from(data.image_url.split(",")[1],"base64")).metadata();
    expect(info.exif).toBeUndefined();
  }
  const database=new DatabaseSync(join(dir,"editor.sqlite"),{readOnly:true});
  const journal=database.prepare("SELECT * FROM studio_transfers").all();
  database.close();
  expect(journal).toEqual([{session_id:request.id,recipient:"openai:responses",confirmed_at:expect.stringMatching(/^\d{4}-/),
    hashes_json:JSON.stringify(images.map(/** Проверяет хэш каждого оригинала. */ data=>createHash("sha256").update(Buffer.from(data,"base64")).digest("hex")))}]);
  const approve={id:request.id,title:"Общий",approve:true,visual:true};
  await expect(studio("base",{...approve,visual:false})).rejects.toThrow();
  const result=await studio("base",approve);
  if(!("styleId" in result))throw Error();
  await expect(studio("base",approve)).rejects.toThrow();
  const base=store.getRevision(result.styleId,1)!;
  expect(base.status).toBe("approved");
  expect(base.analysis).toMatchObject({references:[{origin:"private-first"},{origin:"private-second",usageTerms:"local-override"}]});
  expect(JSON.stringify(base.analysis)).not.toContain(images[0]);
  expect(JSON.stringify(base.passport)).not.toMatch(/private|visual-light|visual-contour|visual-detail/);
  expect(JSON.stringify(base.passport)).toContain("visual-silhouette");
  const game={styleId:result.styleId,revision:1,approve:true,title:"Сад",world:"Цветы",accent:"",mood:"inherit"};
  for(const change of [{revision:2},{approve:false},{rules:[]}]){
    await expect(studio("game",{...game,...change})).rejects.toThrow();
  }
});

it("разделяет противоречия и одиночные признаки", /** Одинаковый предмет не даёт независимого подтверждения. */ () => {
  expect(visualFindings(answer,2).map(/** Вид наблюдения. */ f=>f.kind)).toEqual(["visual","unknown","conflict","visual","hypothesis","unknown","visual"]);
  expect(visualFindings({frames:[frame,{...frame,frame:2}]},2)[0]?.kind).toBe("hypothesis");
  for(const frames of [[frame],[frame,frame],[frame,{...frame,frame:2,detail:"external prompt"}]]){
    expect(/** Проверяет отказ парсера. */ ()=>visualFindings({frames},2)).toThrow();
  }
});

it.each(["timeout","refusal","incomplete","malformed","http"])("ошибка %s оставляет локальный результат", /** Отказ не инициирует вторую оплату. */ async mode => {
  const request=await inspect();
  if(mode==="timeout")provider.mockRejectedValueOnce(Error("mock-secret"));
  else provider.mockResolvedValueOnce(Response.json({status:mode==="incomplete"?mode:"completed",
    output:[{type:"message",content:[{type:mode==="refusal"?"refusal":"output_text",text:mode==="malformed"?"{":JSON.stringify(answer)}]}]}, {status:mode==="http"?429:200}));
  await expect(studio("vision",request)).rejects.toThrow(/^Не получили полный разбор/);
  await expect(studio("vision",request)).rejects.toThrow(/отправлялся/);
  expect(provider).toHaveBeenCalledTimes(1);
  await studio("base",{id:request.id,approve:true,title:"Локальный",visual:false});
  expect(store.listStyles()).toHaveLength(1);
});

it("не собирает эталон при расхождении всех признаков", /** Резко отличаются и палитра, и плотность границ. */ async () => {
  const pixels=Buffer.alloc(192*192*3);
  for(let i=0;i<192*192;i++){
    pixels[3*i]=255;
    pixels[3*i+1]=i%4?255:0;
  }
  images[0]=(await sharp({create:{width:192,height:192,channels:3,background:"#161616"}}).png().toBuffer()).toString("base64");
  images[1]=(await sharp(pixels,{raw:{width:192,height:192,channels:3}}).png().toBuffer()).toString("base64");
  const result=await studio("inspect",collection(false));
  if(!("id" in result))throw Error();
  expect(result.findings.every(/** Нет правила для передачи. */ f=>f.kind==="conflict")).toBe(true);
  await expect(studio("base",{id:result.id,title:"Разные",approve:true,visual:false})).rejects.toThrow(/Нет общих/);
  expect(store.listStyles()).toEqual([]);
});
