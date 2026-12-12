"""Pitch-preserving slowdown for fixed-speed tab recordings."""
import av
import numpy as np


def restore_speed(samples, rate, speed):
    if speed == 1:
        return samples
    graph = av.filter.Graph()
    source = graph.add_abuffer(sample_rate=rate, format="flt", layout="mono")
    tempo = graph.add("atempo", str(1 / speed))
    sink = graph.add("abuffersink")
    source.link_to(tempo)
    tempo.link_to(sink)
    graph.configure()
    frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="flt", layout="mono")
    frame.sample_rate = rate
    frame.pts = 0
    source.push(frame)
    source.push(None)
    chunks = []
    while True:
        try:
            chunks.append(sink.pull().to_ndarray().ravel())
        except av.error.EOFError:
            break
    if not chunks:
        raise ValueError("No audio after speed conversion")
    return np.concatenate(chunks)

