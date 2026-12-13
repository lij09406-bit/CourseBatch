import test from "node:test";
import assert from "node:assert/strict";
import {Session} from "../edge/session.mjs";

test("变速时不导出，结束后按录制顺序导出，重复停止不重复下载", async () => {
  const files = [];
  const session = new Session({}, {}, {
    async save(data, chunks, ready) {
      await ready;
      files.push(data.part);
    },
    saving() {}, done() {}
  });
  session.release = () => {};
  session.queuePart({part:1},[]);
  session.queuePart({part:2},[]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(files,[]);
  await session.stop("manual");
  await session.stop("manual");
  assert.deepEqual(files,[1,2]);
});
