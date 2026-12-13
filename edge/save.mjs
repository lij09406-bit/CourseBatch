// Assemble JSON in bounded pieces. Full-course base64 plus a second JSON string
// can otherwise exceed the browser's maximum string size.
export async function packagePart(data, chunks) {
  const audio = new Blob(chunks);
  if (!audio.size) {
    data.review = true;
    if (!data.warnings.includes("no-audio")) data.warnings.push("no-audio");
  }
  const {frames, ...meta} = data;
  const parts = [JSON.stringify(meta).slice(0,-1), ',"frames":['];
  for (let i = 0; i < frames.length; i++) {
    if (i) parts.push(",");
    parts.push(JSON.stringify(frames[i]));
  }
  parts.push('],"audio":"');
  const block = 3 * 1024 * 1024; // Align all non-final blocks on base64 triples.
  for (let i = 0; i < audio.size; i += block) {
    const bytes = new Uint8Array(await audio.slice(i,i + block).arrayBuffer());
    if (bytes.toBase64) parts.push(bytes.toBase64());
    else {
      for (let j = 0; j < bytes.length; j += 24576) {
        parts.push(btoa(String.fromCharCode(...bytes.subarray(j,j + 24576))));
      }
    }
  }
  parts.push('"}');
  return new Blob(parts, {type:"application/json"});
}

export function destination(data) {
  return "course-batch-inbox/" + (data.review ? "review/" : "") + "course-" + data.id + ".json";
}

export async function download(url, filename, api = chrome.downloads) {
  const id = await api.download({url, filename, saveAs:false, conflictAction:"uniquify"});
  const deadline = performance.now() + 120000;
  while (true) {
    const [item] = await api.search({id});
    if (!item || item.state === "interrupted") throw Error("下载中断，请检查下载权限和磁盘空间。");
    if (item.state === "complete") return item.filename;
    if (performance.now() > deadline) throw Error("下载超过两分钟，请先检查 Edge 的下载记录。");
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
