import test from "node:test";
import assert from "node:assert/strict";
import {Monitor, Segment} from "../edge/timeline.mjs";
import {boundary, shouldSample} from "../edge/session.mjs";
test("manual mode stays active after missing player timeout",()=>{
  const m=new Monitor(null,true);
  assert.equal(m.check(120).stop,null);
  assert.equal(m.check(120).state,"manual-capture");
  assert.equal(m.update({position:50,speed:2},120),false);
  assert.equal(m.check(121).player,null);
  assert.ok(m.check(121).warnings.includes("silent"));
});
test("automatic mode retains missing player timeout",()=>{
  assert.equal(new Monitor(null).check(60).stop,"unknown-timeout");
});
test("manual segment retains frames without invented media time",()=>{
  const s=new Segment({courseId:"manual",part:1,captureMode:"manual"},null,0);
  s.frame("sample",null,6);
  s.signal(0.1,[]);
  s.close("manual",null,12);
  assert.equal(s.data.speed,null);
  assert.equal(s.data.frames[0].mediaTime,null);
  assert.equal(s.data.frames[0].seconds,null);
  assert.equal(s.data.frames[0].elapsed,6);
  assert.equal(s.data.review,true);
});
test("manual frame limit and capture interval",()=>{
  assert.equal(boundary({frames:Array(240),speed:null},null),"frame-limit");
  assert.equal(shouldSample("playing",6,0),true);
  assert.equal(shouldSample("playing",5,0),false);
});
