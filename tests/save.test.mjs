import test from "node:test";
import assert from "node:assert/strict";
import {packagePart, destination, download} from "../edge/save.mjs";

test("多个录音块拼接后可逐字节还原，中文标题和帧可读",async ()=>{
  const part = {id:"123", title:'高数 "极限"', events:[],frames:[{jpeg:"a"},{jpeg:"b"}]};
  const raw = Buffer.alloc(3*1024*1024+5, 240);
  const file = await packagePart(part,[new Blob([raw.subarray(0,5)]),new Blob([raw.subarray(5)])]);
  const {audio,...metadata} = JSON.parse(await file.text());
  assert.deepEqual(metadata,part);
  assert.deepEqual(Buffer.from(audio,"base64"),raw);
});
test("待复核文件隔离，正常文件保持 watch.ps1 所需的文件名",()=>{
  assert.equal(destination({id:"321"}),"course-batch-inbox/course-321.json");
  assert.equal(destination({id:"321",review:true}),"course-batch-inbox/review/course-321.json");
});
test("录音器没有吐出数据时，留下截图和日志供核对",async()=>{
  const data = {id:"333",frames:[{jpeg:"img"}],events:[],warnings:[]};
  const result = JSON.parse(await (await packagePart(data,[])).text());
  assert.equal(result.audio,"");
  assert.equal(result.review,true);
  assert.deepEqual(result.frames,[{jpeg:"img"}]);
  assert.equal(destination(result),"course-batch-inbox/review/course-333.json");
});
test("中断不报告成功，重新下载后返回硬盘文件名", async()=>{
  let state = "interrupted";
  const api={download:async()=>7,search:async()=>[{state,filename:"saved.json"}]};
  await assert.rejects(download("blob:test","course-123.json",api));
  state="complete";
  assert.equal(await download("blob:test","course-123.json",api),"saved.json");
});
