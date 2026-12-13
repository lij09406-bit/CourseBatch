import test from "node:test";
import assert from "node:assert/strict";
import {boundary, shouldSample} from "../edge/session.mjs";

test("变速立即切段，不因暂停、同速或暂时失去读数反复切段",()=>{
  const active = {speed:2,frames:[]};
  assert.equal(boundary(active,{speed:1.5}),"ratechange");
  assert.equal(boundary(active,{paused:true,speed:2}),null);
  assert.equal(boundary(active,null),null);
  assert.equal(boundary({speed:null,frames:[]},{speed:1}),"detected");
});
test("帧数达到上限后分段，保留前段而非丢弃截图",()=>{
  assert.equal(boundary({speed:1,frames:Array(240)},{speed:1}),"frame-limit");
});
test("根据实际媒体时间决定取帧，暂停不重拍，向后跳转重新采样",()=>{
  assert.equal(shouldSample("paused",40,40),false);
  assert.equal(shouldSample("playing",44,40),false);
  assert.equal(shouldSample("playing",46,40),true);
  assert.equal(shouldSample("playing",4,40),true);
  assert.equal(shouldSample("playing",0,null),true);
  assert.equal(shouldSample("stalled",40,30),false);
});
