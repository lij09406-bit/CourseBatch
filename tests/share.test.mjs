import test from "node:test";
import assert from "node:assert/strict";
import {requestTabShare, validateTabShare} from "../edge/share.mjs";
const stream = (surface, audio=true) => ({
  getVideoTracks:()=>[{getSettings:()=>({displaySurface:surface})}],
  getAudioTracks:()=>audio?[{}]:[]
});
test("picker requests tab video and audio without sharing current tab or switching",()=>{
  const expected = Promise.resolve("stream");
  const result = requestTabShare({getDisplayMedia(options){
    assert.equal(options.video.displaySurface,"browser");
    assert.equal(options.audio.suppressLocalAudioPlayback,true);
    assert.equal(options.selfBrowserSurface,"exclude");
    assert.equal(options.surfaceSwitching,"exclude");
    assert.equal(options.monitorTypeSurfaces,"exclude");
    assert.equal(options.systemAudio,"exclude");
    return expected;
  }});
  assert.equal(result,expected);
});
test("only browser tab with audio is accepted",()=>{
  assert.doesNotThrow(()=>validateTabShare(stream("browser")));
  assert.throws(()=>validateTabShare(stream("window")),/仅允许/);
  assert.throws(()=>validateTabShare(stream("monitor")),/仅允许/);
  assert.throws(()=>validateTabShare(stream("browser",false)),/音频/);
});
