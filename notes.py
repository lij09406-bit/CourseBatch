import argparse
import base64
import io
import json
import msvcrt
import re
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

MODEL = "qwen3.5:4b-q4_K_M"
ASR = "Qwen/Qwen3-ASR-0.6B"
BLOCK = 30
RATE = 16000
NOTE_BLOCKS = 20
MERGE_BATCH = 6
PROJECT = Path(__file__).resolve().parent
APPROVED = PROJECT / "Approved-Notes"

DEADLINE = None


@contextmanager
def workflow_lock():
    with (PROJECT / ".workflow.lock").open("a+b") as lock:
        while True:
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                if error.errno != 13:
                    raise
                time.sleep(0.25)
            else:
                break
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def approve_notes(recording, draft=None):
    if not re.fullmatch(r"course-\d+\.json", recording.name):
        raise ValueError("Approval requires the exact course-<timestamp>.json path.")

    draft = draft or recording.with_suffix(".notes.md")
    if draft.suffix.lower() != ".md":
        raise ValueError("The approved draft must be a Markdown file.")
    if draft.is_symlink() or APPROVED.is_symlink():
        raise ValueError("Approval paths must not be symbolic links.")
    destination = APPROVED / f"{recording.stem}.md"
    if destination.is_symlink():
        raise ValueError("The archive destination must not be a symbolic link.")

    if draft.exists():
        content = draft.read_bytes()
        if not content.strip():
            raise ValueError("The selected draft is empty.")
        APPROVED.mkdir(exist_ok=True)
        if not destination.exists():
            temporary = destination.with_suffix(".md.tmp")
            temporary.write_bytes(content)
            temporary.rename(destination)
        if destination.read_bytes() != content:
            raise ValueError("An archived note already exists with different content.")
    elif not destination.is_file() or not destination.read_bytes().strip():
        raise FileNotFoundError(f"No draft or verified archive for {recording.stem}.")

    # Remove the capture before its draft so the watcher cannot pick it up again.
    artifacts = [
        recording,
        recording.with_suffix(".json.crdownload"),
        recording.with_suffix(".transcript.json"),
        recording.with_suffix(".transcript.json.tmp"),
        recording.with_suffix(".transcript.partial.json"),
        recording.with_suffix(".transcript.partial.json.tmp"),
        recording.with_suffix(".notes.md"),
        recording.with_suffix(".notes.md.tmp"),
        recording.with_suffix(".notes.partial.json"),
        recording.with_suffix(".notes.partial.json.tmp"),
        draft,
    ]
    for artifact in artifacts:
        if artifact.exists() or artifact.is_symlink():
            if artifact.resolve() == destination.resolve() or APPROVED in artifact.resolve().parents:
                continue
            artifact.unlink()
    print(f"Approved and archived: {destination}", flush=True)


def load_asr():
    import torch
    from qwen_asr import Qwen3ASRModel

    gpu = torch.cuda.is_available()
    return Qwen3ASRModel.from_pretrained(
        ASR, dtype=torch.bfloat16 if gpu else torch.float32,
        device_map="cuda:0" if gpu else "cpu", max_new_tokens=512,
    )


def transcribe(recording, output):
    import av
    import numpy as np
    from tempo import restore_speed

    speed = recording.get("speed", 1)
    if speed not in (1, 1.25, 1.5, 1.75, 2):
        raise ValueError("Unsupported playback speed")

    checkpoint = output.with_name(output.stem.replace(".transcript", ".transcript.partial") + ".json")
    result = json.loads(checkpoint.read_bytes()) if checkpoint.is_file() else []
    resume_at = len(result)
    model = None
    batch = []
    next_index = 0
    pending = np.empty(round(RATE * BLOCK / speed), dtype=np.float32)
    used = 0
    batch_size = 6

    def flush():
        nonlocal model
        voiced = [samples for _, samples in batch if samples is not None]
        recognized = iter(())
        if voiced:
            if model is None:
                model = load_asr()
            recognized = iter(model.transcribe(audio=[(samples, RATE) for samples in voiced]))
        for index, samples in batch:
            text = next(recognized).text if samples is not None else ""
            result.append({"seconds": index * BLOCK, "text": text})
        atomic_write(checkpoint, json.dumps(result, ensure_ascii=False))
        print(f"Scanned {len(result) * BLOCK}s of audio ({len(voiced)} voiced blocks in batch)", flush=True)
        batch.clear()

    def enqueue(samples):
        nonlocal next_index
        index = next_index
        next_index += 1
        if index < resume_at:
            return
        # Encoding noise can contain isolated spikes. Check 100 ms RMS windows.
        window = RATE // 10
        complete = len(samples) // window * window
        windows = samples[:complete].reshape(-1, window)
        has_audio = np.any(np.mean(windows ** 2, axis=1) > 1e-7)
        if complete < len(samples):
            has_audio = has_audio or np.mean(samples[complete:] ** 2) > 1e-7
        restored = None
        if has_audio:
            if len(samples) < RATE // 4:
                samples = np.pad(samples, (0, RATE // 4 - len(samples)))
            restored = restore_speed(samples.copy(), RATE, speed)
        batch.append((index, restored))
        if len(batch) >= batch_size:
            flush()

    def buffer_samples(values):
        nonlocal used
        while len(values):
            count = min(len(pending) - used, len(values))
            pending[used:used + count] = values[:count]
            used += count
            values = values[count:]
            if used == len(pending):
                enqueue(pending)
                used = 0

    resampler = av.AudioResampler(format="fltp", layout="mono", rate=RATE)
    with av.open(io.BytesIO(base64.b64decode(recording["audio"]))) as container:
        for frame in container.decode(audio=0):
            for sample in resampler.resample(frame):
                buffer_samples(sample.to_ndarray().ravel())
        for sample in resampler.resample(None):
            buffer_samples(sample.to_ndarray().ravel())
    if used:
        enqueue(pending[:used])
    if batch:
        flush()
    if not result or not any(item["text"].strip() for item in result):
        raise RuntimeError("No speech recognized. Check that tab audio was shared.")
    atomic_write(output, json.dumps(result, ensure_ascii=False, indent=2))
    checkpoint.unlink(missing_ok=True)


def atomic_write(path, content):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(content, encoding="utf-8")
    temporary.replace(path)


def ollama(prompt, images=(), token_limit=950):
    timeout = min(300, DEADLINE - time.monotonic()) if DEADLINE is not None else 300
    if timeout <= 0:
        raise TimeoutError("The processing time budget has been reached.")
    body = json.dumps({
        "model": MODEL, "stream": False, "think": False, "keep_alive": "5m",
        "options": {"num_ctx": 8192, "num_predict": token_limit, "temperature": 0.2},
        "messages": [{"role": "user", "content": prompt, "images": list(images)}],
    }).encode()
    request = Request("http://127.0.0.1:11434/api/chat", data=body,
                      headers={"Content-Type": "application/json"})
    opener = build_opener(ProxyHandler({}))
    with opener.open(request, timeout=timeout) as response:
        result = json.load(response)
    content = result["message"]["content"].strip()
    if not content or result.get("done_reason") == "length":
        raise RuntimeError(f"Ollama returned empty or truncated notes (reason: {result.get('done_reason')}).")
    return content


NOTE_STYLE = (
    "你负责把课堂材料整理成中文考前复习笔记。用 Markdown 按知识点组织，"
    "优先写老师明确强调的考点、标准答案和易错区别。老师只讲到部分答案时注明范围，"
    "区分简答题的总纲与其下单独考单选、多选的细节。老师给出题干时写出题干和答案；"
    "不能确认哪个知识点对应题型时，省略题型。每条先写结论，再写必要的关键词。"
    "去掉开场、重复、口头语、逐句转写和对截图颜色位置的描述。"
    "截图用于核对板书和教材措辞。在一至两个关键考点后附 [MM:SS] 作为课程回看位置。"
    "依据输入，遇到听写存疑且无法从画面确认的内容就略去。"
    "直接输出正文。第一行用 ## 开始一个有实质内容的小节，不加总标题或前言。"
)


def timestamp(seconds):
    minutes, seconds = divmod(round(seconds), 60)
    return f"{minutes:02d}:{seconds:02d}"


def select_frames(frames, start, end):
    candidates = [item for item in frames if start <= item["seconds"] < end]
    if len(candidates) <= 3:
        return candidates
    selected = [
        min(candidates, key=lambda item: abs(item["seconds"] - (start + (end - start) * ratio)))
        for ratio in (0.18, 0.65, 0.91)
    ]
    return list({item["seconds"]: item for item in selected}.values())


def course_time(recording, seconds):
    speed = recording.get("speed", 1)
    for event in reversed(recording.get("events", [])):
        delta = seconds - event["elapsed"] * speed
        if delta >= 0:
            return event["position"] + (0 if event["paused"] else delta)
    return seconds


def summarize_group(group, recording):
    start = group[0]["seconds"]
    end = group[-1]["seconds"] + BLOCK
    chosen = select_frames(recording["frames"], start, end)
    transcript = "\n".join(
        f'{timestamp(course_time(recording, item["seconds"]))} {item["text"]}' for item in group
    )
    image_times = "、".join(timestamp(course_time(recording, item["seconds"])) for item in chosen)
    prompt = (
        f"{NOTE_STYLE}\n"
        "这是一段课程材料。优先保留明确考点和完整的答题清单，目标 180–350 字。"
        "若讲到一道题的多个答案点，合并在同一道题下。"
        f"\n配图时间（依输入顺序）：{image_times or '无'}。\n讲稿：\n{transcript}"
    )
    return ollama(prompt, [item["jpeg"] for item in chosen])


def merge_notes(sections, final):
    target = (
        "生成一份全课复习笔记，保留主要主题和必要的答题关键词。"
        "每个主题只出现一次，主题之间有明确层次。目标 1200–1700 字。"
        if final else
        "合并这批提要中的重复知识点，保留各主题的答题关键词供下一轮合并。目标 500–750 字。"
    )
    return ollama(f"{NOTE_STYLE}\n{target}\n分段提要：\n" + "\n\n".join(sections),
                  token_limit=3200 if final else 1700)


def write_notes(recording, segments, output):
    if not segments:
        raise ValueError("Transcript has no segments.")
    checkpoint = output.with_suffix(".partial.json")
    extracts = json.loads(checkpoint.read_bytes()) if checkpoint.is_file() else {}
    sections = []
    for index in range(0, len(segments), NOTE_BLOCKS):
        group = segments[index:index + NOTE_BLOCKS]
        if not any(item["text"].strip() for item in group):
            continue
        key = str(group[0]["seconds"])
        if key not in extracts:
            extracts[key] = summarize_group(group, recording)
            atomic_write(checkpoint, json.dumps(extracts, ensure_ascii=False))
            print(f"Extracted study points through {group[-1]['seconds'] + BLOCK}s", flush=True)
        sections.append(extracts[key])
    if not sections:
        raise ValueError("Transcript contains no recognized speech.")
    while len(sections) > MERGE_BATCH:
        sections = [
            merge_notes(sections[index:index + MERGE_BATCH], final=False)
            for index in range(0, len(sections), MERGE_BATCH)
        ]
    notes = sections[0] if len(sections) == 1 else merge_notes(sections, final=True)
    title = " ".join(recording.get("title", "").split())[:120]
    heading = f"{title}｜复习笔记" if title else "课程复习笔记"
    atomic_write(output, f"# {heading}\n\n" + notes + "\n")
    checkpoint.unlink(missing_ok=True)


def main():
    global DEADLINE
    parser = argparse.ArgumentParser()
    parser.add_argument("recording", nargs="?", type=Path)
    parser.add_argument("--output", type=Path, help="Write notes to a separate path.")
    parser.add_argument("--budget-seconds", type=int, help="Limit processing time for this run.")
    parser.add_argument("--approve", action="store_true", help="Archive the accepted draft, then clean up its recording and work files.")
    parser.add_argument("--draft", type=Path, help="Select a revised Markdown draft for approval.")
    parser.add_argument("--warmup", action="store_true")
    parser.add_argument("--asr-worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.draft is not None and not args.approve:
        parser.error("--draft requires --approve.")
    if args.approve and (args.warmup or args.asr_worker or args.output is not None):
        parser.error("--approve cannot be combined with processing options.")
    if args.warmup:
        load_asr()
        print("ASR loaded.")
        return
    if args.recording is None:
        parser.error("Provide a capture JSON file.")
    path = args.recording
    if args.budget_seconds is not None:
        DEADLINE = time.monotonic() + args.budget_seconds
    transcript = path.with_suffix(".transcript.json")
    if args.asr_worker:
        recording = json.loads(path.read_text(encoding="utf-8"))
        transcribe(recording, transcript)
        return

    with workflow_lock():
        if args.approve:
            approve_notes(path, args.draft)
            return
        if (APPROVED / f"{path.stem}.md").is_file():
            print(f"Course already approved: {path.stem}", flush=True)
            return
        if not path.is_file():
            parser.error(f"Recording does not exist: {path}")
        if not transcript.exists():
            timeout = DEADLINE - time.monotonic() if DEADLINE is not None else None
            try:
                subprocess.run([sys.executable, __file__, str(path), "--asr-worker"],
                               check=True, timeout=timeout)
            except subprocess.TimeoutExpired:
                raise SystemExit("Time budget reached. The last ASR checkpoint was kept.")
        recording = json.loads(path.read_text(encoding="utf-8"))
        segments = json.loads(transcript.read_text(encoding="utf-8"))
        output = args.output or path.with_suffix(".notes.md")
        write_notes(recording, segments, output)
        print(f"Draft ready for review: {output}", flush=True)


if __name__ == "__main__":
    main()

