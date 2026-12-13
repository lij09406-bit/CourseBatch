"""Offline Edge test. Only generated local video and a fresh temporary profile."""
import base64
import json
from pathlib import Path
import shutil
import tempfile
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output" / "playwright"
HOST = "http://127.0.0.1:49271"
# Both pages build their clips in parallel. No course files, server or credentials.
GENERATE = """async ([hz, color]) => {
  document.title = '模拟课程 ' + hz;
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 360;
  const pen = canvas.getContext('2d');
  const sound = new AudioContext();
  await sound.resume();
  const tone = sound.createOscillator(), dest = sound.createMediaStreamDestination();
  tone.frequency.value = hz;
  tone.connect(dest);
  const stream = canvas.captureStream(12);
  stream.addTrack(dest.stream.getAudioTracks()[0]);
  const r = new MediaRecorder(stream, {mimeType:'video/webm;codecs=vp8,opus'});
  const chunks = [];
  r.ondataavailable = e => chunks.push(e.data);
  r.onstop = () => {
    const v = document.querySelector('video');
    v.src = URL.createObjectURL(new Blob(chunks, {type:'video/webm'}));
    v.playbackRate = 2;
    sound.close();
  };
  tone.start();
  r.start();
  let n = 0;
  const tick = setInterval(() => {
    pen.fillStyle = color; pen.fillRect(0,0,640,360);
    pen.fillStyle = 'white'; pen.font = '54px sans-serif';
    pen.fillText(hz + ' Hz  ' + (++n), 120, 180);
    pen.fillRect((n*11)%640, 260, 60, 40);
  }, 80);
  setTimeout(() => {clearInterval(tick); r.stop()}, 20000);
}"""
DECODE = """async ({audio, frame}) => {
  const ctx = new AudioContext({sampleRate:48000});
  const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
  const data = await ctx.decodeAudioData(bytes.buffer);
  const samples = data.getChannelData(0);
  const power = hz => {
    let x = 0, y = 0, total = 0;
    for (let i=0; i<samples.length; i++) {
      const phase = i * 2 * Math.PI * hz / data.sampleRate;
      x += Math.cos(phase)*samples[i]; y += Math.sin(phase)*samples[i];
      if (i%4800===4799) {total+=Math.hypot(x,y);x=y=0;}
    }
    return total;
  };
  const img = new Image();
  img.src = 'data:image/jpeg;base64,' + frame;
  await img.decode();
  const pen = document.createElement('canvas').getContext('2d');
  pen.drawImage(img, 0, 0, 300, 150);
  const [red,,blue] = pen.getImageData(150,75,1,1).data;
  await ctx.close();
  return [data.duration,power(440),power(880),red,blue];
}"""


def exercise(ctx, tmp):
    worker = (ctx.service_workers or [ctx.wait_for_event("serviceworker", timeout=6000)])[0]
    pages = [ctx.pages[0], ctx.new_page()]
    ctx.route(HOST + "/**", lambda route: route.fulfill(
        content_type="text/html", body='<style>*{margin:0}video{width:100vw;height:100vh}</style><video></video>'))
    for page, tone, color in zip(pages, [440, 880], ["#aa0000", "#0000aa"]):
        page.goto(f"{HOST}/{tone}")
        page.evaluate(GENERATE, [tone, color])
    # Invoke the extension button on each fixture tab just as a user grants access.
    browser = ctx.browser.new_browser_cdp_session()
    for page in pages:
        page.bring_to_front()
        tabs = browser.send("Target.getTargets", {"filter":[{"type":"tab"}, {"exclude":True}]})
        info, = [t for t in tabs["targetInfos"] if t["url"] == page.url]
        browser.send("Extensions.triggerAction", {
            "id":worker.url.split("/")[2], "targetId":info["targetId"]})
        page.wait_for_timeout(600)
    panel, = [p for p in ctx.pages if p.url.startswith("chrome-extension://")]
    for page in [*pages, panel]:
        ctx.new_cdp_session(page).send("Emulation.setFocusEmulationEnabled", {"enabled":False})
    for page in pages:
        page.wait_for_function("document.querySelector('video').readyState >= 2", timeout=34000,polling=150)
        print("source RMS",page.evaluate("""async () => {
          const bytes = await (await fetch(document.querySelector('video').src)).arrayBuffer();
          const samples = (await new AudioContext().decodeAudioData(bytes)).getChannelData(0);
          return Math.sqrt(samples.reduce((s,x)=>s+x*x,0)/samples.length);
        }"""))
    errors = []
    panel.on("pageerror", lambda error: errors.append(str(error)))
    ctx.new_cdp_session(panel).send("Browser.setDownloadBehavior", {"behavior":"default"})
    expect(panel.locator("#courses section")).to_have_count(2)
    expect(panel.locator("[data-field=speed]").filter(has_text="2 ×")).to_have_count(2,timeout=4000)
    panel.locator("#all").check()
    quiet_control = panel.locator("#quiet")
    expect(quiet_control).not_to_be_checked(timeout=1000)
    panel.evaluate("""() => {
      window.testOutputs = [];
      const gain = AudioContext.prototype.createGain;
      AudioContext.prototype.createGain = function() {
        const node = gain.call(this);
        window.testOutputs.push(node);
        return node;
      };
    }""")
    panel.locator("#begin").click()
    try:
        expect(panel.locator("[data-field=stop]:enabled")).to_have_count(2,timeout=7500)
        for p in pages:
            p.wait_for_function("document.querySelector('video').currentTime > 3", timeout=5000,polling=100)
        expect(panel.locator("[data-field=level]").filter(has_text="有声")).to_have_count(2)
        # Probe the actual speaker gain via Web Audio in the test panel.
        gains = "() => window.testOutputs.slice(-2).map(node => node.gain.value)"
        assert panel.evaluate(gains) == [1,1]
        quiet_control.check()
        assert panel.evaluate(gains) == [0,0]
        quiet_control.uncheck()
        assert panel.evaluate(gains) == [1,1]
        panel.screenshot(path=OUT / "live.png", full_page=True)
        pages[0].evaluate("document.querySelector('video').muted=true")
        pages[1].evaluate("document.querySelector('video').pause()")
        expect(panel.locator("[data-field=warning]").filter(has_text="播放器已静音")).to_have_count(1)
        expect(panel.locator("[data-field=state]").filter(has_text="已暂停")).to_have_count(1)
        panel.wait_for_timeout(900)
        panel.screenshot(path=OUT / "panel.png", full_page=True)
        pages[0].evaluate("document.querySelector('video').muted=false")
        pages[1].evaluate("document.querySelector('video').play()")
        pages[0].evaluate("document.querySelector('video').playbackRate=1.5")
        panel.wait_for_timeout(2000)
        assert not list((tmp/"downloads").rglob("course-*.json")), "变速时不应提前导出"
        expect(panel.locator("[data-field=stop]:enabled")).to_have_count(2)
        pages[0].evaluate("document.querySelector('video').currentTime=12")
        other = ctx.new_page()
        other.bring_to_front()
        panel.wait_for_timeout(500)
        visibility = [page.evaluate("document.visibilityState") for page in [*pages,panel]]
        print("fixture and panel visibility",visibility)
        assert not panel.evaluate("async () => (await chrome.tabs.getCurrent()).active")
        window = ctx.new_cdp_session(panel)
        win_id = window.send("Browser.getWindowForTarget")["windowId"]
        window.send("Browser.setWindowBounds",{"windowId":win_id,"bounds":{"windowState":"minimized"}})
        panel.wait_for_timeout(2500)
        bounds = window.send("Browser.getWindowForTarget")["bounds"]
        assert bounds["windowState"] == "minimized", bounds
        print("window state", bounds["windowState"])
        window.send("Browser.setWindowBounds",{"windowId":win_id,"bounds":{"windowState":"normal"}})
        expect(panel.locator("[data-field=start]:enabled")).to_have_count(2,timeout=25000)
        expect(panel.locator("[data-field=status]").filter(has_text="已保存")).to_have_count(2)
        assert panel.locator("progress").evaluate_all("bars => bars.every(b => b.value === 1)")
        assert not errors, errors
    finally:
        print(panel.locator("body").inner_text(), errors)
        panel.screenshot(path=OUT / "result.png",full_page=True)
    paths = panel.evaluate("async () => (await chrome.downloads.search({})).map(d=>d.filename)")
    print("downloads", paths)
    files = [Path(path) for path in paths if Path(path).is_relative_to(tmp)]
    assert len(files) == 3, files
    items = [json.loads(path.read_bytes()) for path in files]
    assert len({item["courseId"] for item in items}) == 2
    assert len({item["id"] for item in items}) == 3
    for item in items:
        assert not item["review"]
        assert tmp/"downloads"/"course-batch-inbox"/f"course-{item['id']}.json" in files
        assert item["frames"] and base64.b64decode(item["audio"])[:4] == b"\x1aE\xdf\xa3"
        result = panel.evaluate(DECODE, dict(audio=item["audio"],frame=item["frames"][0]["jpeg"]))
        duration, low, high, red, blue = result
        print(item["title"], item["part"], item["speed"], item["reason"], len(item["frames"]),
              "seconds/440Hz/880Hz/red/blue", [round(x,2) for x in result])
        assert abs(duration-item["duration"]) < 0.6
        if "440" in item["title"]:
            assert low > max(2, high*5) and red > blue+40
        else:
            assert high > max(2, low*5) and blue > red+40
        assert all(f["mediaTime"] is not None and f["elapsed"] >= 0 for f in item["frames"])
    a, b = sorted([item for item in items if "440" in item["title"]], key=lambda item:item["part"])
    c, = [item for item in items if "880" in item["title"]]
    assert a["courseId"] == b["courseId"] != c["courseId"]
    assert [a["speed"], b["speed"], c["speed"]] == [2, 1.5, 2]
    assert [a["reason"], b["reason"], c["reason"]] == ["ratechange", "ended", "ended"]
    assert any(e["muted"] for e in a["events"])
    assert any(e["type"]=="seeked" for e in b["events"])
    assert any(e["type"]=="pause" and e["position"] < 10 for e in c["events"])
    assert abs(b["captureOffset"]-a["duration"]) < 0.1
    print("PASS dual capture")
    # Closing a source tab should preserve its own recording and let the other run.
    panel.bring_to_front()
    for p in pages:
        p.evaluate("document.querySelector('video').currentTime=0")
    panel.locator("#begin").click()
    expect(panel.locator("[data-field=stop]:enabled")).to_have_count(2,timeout=7500)
    panel.wait_for_timeout(2400)
    for pos in [12,3]:
        pages[1].evaluate("t => {document.querySelector('video').currentTime=t}",pos)
        panel.wait_for_timeout(400)
    assert len(list((tmp/"downloads").rglob("course-*.json"))) == 3
    pages[0].close()
    expect(panel.locator("[data-field=stop]:enabled")).to_have_count(1)
    panel.wait_for_timeout(1400)
    panel.locator("#end").click()
    expect(panel.locator("[data-field=status]").filter(has_text="已保存 1 段。")).to_have_count(2,timeout=8000)
    new = [json.loads(f.read_bytes()) for f in (tmp/"downloads").rglob("course-*.json") if f not in files]
    assert len(new) == 2
    early, late = sorted(new, key=lambda x:x["duration"])
    print("second run", [(i["reason"],i["duration"]) for i in [early,late]])
    assert "440" in early["title"] and early["reason"] in ("closed","track-ended")
    assert "880" in late["title"] and late["reason"] == "manual"
    assert len([e for e in late["events"] if e["type"] == "seeked"]) >= 2
    assert late["duration"] > early["duration"] + 1
    assert not errors, errors
    print("PASS close and manual stop")
    pages[1].evaluate("""() => {
        const video = document.querySelector('video');
        video.pause(); video.currentTime = 0; video.playbackRate = 1; video.muted = true;
    }""")
    panel.locator("#begin").click()
    expect(panel.locator("[data-field=stop]:enabled")).to_have_count(1)
    expect(panel.locator("[data-field=warning]").filter(has_text="连续 10 秒")).to_have_count(1, timeout=14000)
    panel.locator("#end").click()
    expect(panel.locator("[data-field=status]").filter(has_text="待核对")).to_have_count(1)
    file, = (tmp/"downloads"/"course-batch-inbox"/"review").glob("course-*.json")
    quiet = json.loads(file.read_bytes())
    assert quiet["review"] and "no-sound" in quiet["warnings"]
    assert quiet["duration"] >= 10 and quiet["reason"] == "manual"
    assert not errors, errors
    print("PASS silent segment",quiet["warnings"])


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
        tmp = Path(directory)
        profile = tmp/"profile"/"Default"
        profile.mkdir(parents=True)
        (tmp/"downloads").mkdir()
        (profile/"Preferences").write_text(json.dumps({
            "download":{"default_directory":str(tmp/"downloads"),"prompt_for_download":False}
        }),encoding="utf8")
        extension = shutil.copytree(ROOT/"edge", tmp/"edge")
        manifest = extension/"manifest.json"
        settings = json.loads(manifest.read_bytes())
        settings["host_permissions"] = settings["content_scripts"][0]["matches"] = ["http://127.0.0.1/*"]
        manifest.write_text(json.dumps(settings),encoding="utf8")
        with pw.chromium.launch_persistent_context(
            tmp/"profile",channel="msedge",headless=True,downloads_path=tmp/"downloads",
            viewport={"width":1200,"height":800},ignore_default_args=[
              "--mute-audio","--disable-background-timer-throttling",
              "--disable-backgrounding-occluded-windows","--disable-renderer-backgrounding"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  "--enable-unsafe-extension-debugging",
                  "--autoplay-policy=no-user-gesture-required","--disable-audio-output"]
        ) as context:
            print(context.browser.version)
            exercise(context, tmp)
