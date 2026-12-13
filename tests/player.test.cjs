const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const {webcrypto} = require("node:crypto");

// Exercise the real content script without opening a course site.
function player(overrides = {}) {
  const video = {duration:120, clientWidth:800, clientHeight:450, currentTime:30,
    paused:false, ended:false, muted:false, playbackRate:2, volume:1,
    seeking:false, readyState:4, ...overrides};
  const events = {}, messages = [];
  let handle;
  const document = {
    querySelectorAll: () => [video],
    addEventListener: (type, fn) => events[type] = fn
  };
  const runtime = {
    onMessage:{addListener:fn => handle = fn},
    sendMessage:async msg => messages.push(msg)
  };
  vm.runInNewContext(readFileSync("edge/player.js","utf8"), {
    document, chrome:{runtime}, crypto:webcrypto, performance, Date
  });
  return {
    read:() => {
      let response;
      handle({type:"check-player"}, {}, value => response = value);
      return response;
    },
    fire:type => {
      events[type]?.({target:video, type});
      return messages.at(-1);
    }
  };
}

test("最后一秒手动暂停不会误判为下课", () => {
  const p = player({paused:true, currentTime:119.7});
  assert.equal(p.fire("pause").ended, false);
});
test("短课可以监测，播放器静音可与系统静音区分", () => {
  const p = player({duration:35, volume:0});
  assert.equal(p.read()?.muted, true);
  assert.equal(p.read().duration, 35);
});
test("课程载入晚于面板时，播放器会主动报告", () => {
  const p = player({duration:90});
  assert.equal(p.fire("loadedmetadata")?.speed,2);
});
test("拖动、缓冲与倍速切换都携带同一播放器标识", () => {
  const p = player();
  const id = p.read().playerId;
  assert.ok(id);
  for (const type of ["seeking","seeked","waiting","playing","ratechange","ended"]) {
    const event = p.fire(type);
    assert.equal(event?.event, type);
    assert.equal(event.playerId, id);
    assert.equal(event.position, 30);
    assert.equal(event.speed, 2);
  }
});
