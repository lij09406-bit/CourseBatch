import test from "node:test";
import assert from "node:assert/strict";
import {Monitor, Segment} from "../edge/timeline.mjs";

const read = (position, extra={}) => ({
  playerId:"primary", position, speed:2, duration:600,
  paused:false, ended:false, waiting:false, muted:false, seeking:false, ...extra
});

test("暂停冻结媒体位置，期间不判卡顿，恢复后用新进度", () => {
  const m = new Monitor(read(15));
  m.update(read(17,{paused:true}),1);
  m.update(read(17,{paused:true}),40);
  assert.equal(m.check(40).state,"paused");
  assert.equal(m.check(40).stop,null);
  m.update(read(18),41);
  assert.equal(m.check(41).state,"playing");
  assert.equal(m.check(41).player.position,18);
});

test("进度不动即使没有 waiting 也报警，恢复即清除", () => {
  const m = new Monitor(read(50));
  m.update(read(50),7);
  assert.equal(m.check(7).state,"stalled");
  m.update(read(51),8);
  assert.equal(m.check(8).state,"playing");
  m.update(read(51,{waiting:true}),9);
  assert.equal(m.check(9).state,"waiting");
  m.update(read(51,{waiting:true}),101);
  assert.equal(m.check(101).stop,"stall-timeout");
});

test("拖动后以实际位置为准，乱序消息和另一个播放器不会提前结束", () => {
  const m = new Monitor(read(80,{stamp:100}));
  m.update(read(20,{stamp:102,seeking:true}),2);
  assert.equal(m.check(2).state,"seeking");
  assert.equal(m.update(read(90,{stamp:101,ended:true}),3),false);
  assert.equal(m.update(read(90,{stamp:103,playerId:"other",ended:true}),3),false);
  assert.equal(m.check(3).stop,null);
  assert.equal(m.check(3).player.position,20);
  m.update(read(600,{stamp:104,ended:true}),4);
  assert.equal(m.check(4).stop,"ended");
});

test("失联后标为未知，恢复前不外推，超时保存", () => {
  const m = new Monitor(read(0));
  assert.equal(m.check(6).player,null);
  assert.equal(m.check(6).state,"unknown");
  m.update(read(20),10);
  assert.equal(m.check(10).state,"playing");
  assert.equal(m.check(75).stop,"unknown-timeout");
});

test("长暂停自动保存，短时安静不打断录制，信号恢复即清除", () => {
  const m = new Monitor(read(0));
  m.signal(0,0,1);
  m.update(read(30,{muted:true}),15);
  m.signal(15,0,1);
  assert.deepEqual(m.check(15).warnings.sort(),["frozen","muted","silent"]);
  assert.equal(m.check(15).stop,null);
  m.update(read(33),16);
  m.signal(16,0.1,2);
  assert.deepEqual(m.check(16).warnings,[]);
  m.update(read(34,{paused:true}),17);
  m.update(read(34,{paused:true}),198);
  assert.equal(m.check(198).stop,"pause-timeout");
});

test("分段同时保留原课时间、录制时间和旧版转写坐标", () => {
  const part = new Segment({courseId:"abc",part:2,title:"代数",tabId:5}, read(200), 10);
  part.log("pause", read(204,{paused:true}),12);
  part.log("seeked",read(18),17);
  part.frame("picture",read(20),18);
  part.close("ended",read(600,{ended:true}),20);
  assert.equal(part.data.duration,10);
  assert.deepEqual(part.data.events.map(e=>[e.elapsed,e.position]),[[0,200],[2,204],[7,18],[10,600]]);
  const f = part.data.frames[0];
  assert.equal(f.elapsed,8);
  assert.equal(f.seconds,16);
  assert.equal(f.mediaTime,20);
  assert.ok(f.id);
  assert.equal(part.data.courseId,"abc");
  assert.equal(part.review,false);
});

test("未知位置和未支持的倍速不进入旧转写队列", () => {
  const unknown = new Segment({},null,0);
  unknown.frame("image",null,4);
  assert.equal(unknown.data.frames[0].mediaTime,null);
  assert.equal(unknown.data.speed,null);
  assert.equal(unknown.review,true);
  assert.equal(new Segment({},read(3,{speed:3}),0).review,true);
  const part = new Segment({},read(3),0);
  part.log("unknown",null,9);
  assert.equal(part.review,true);
  assert.equal(part.data.events.at(-1).position,null);
});

test("全段未检出声音的长录制需复核，正常停顿只保留警告", () => {
  const silent = new Segment({},read(0),0);
  silent.signal(0, ["muted"]);
  silent.signal(0, ["silent","muted"]);
  silent.close("ended",read(24),12);
  assert.equal(silent.data.review,true);
  assert.deepEqual(silent.data.warnings,["muted","silent","no-sound"]);
  const voiced = new Segment({},read(0),0);
  voiced.signal(0,["silent"]);
  voiced.signal(0.1,[]);
  voiced.close("ended",read(24),12);
  assert.equal(voiced.data.review,false);
  assert.deepEqual(voiced.data.warnings,["silent"]);
});
