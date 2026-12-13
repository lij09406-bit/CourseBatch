// All times passed to this module are seconds on one monotonic capture clock.
// Player positions are observations only, never elapsed time multiplied by speed.
export class Monitor {
  constructor(player, manual = false) {
    this.manual = manual;
    this.lastSeen = this.lastMotion = this.lastSound = this.lastFrame = 0;
    this.update(player, 0);
  }

  update(player, now) {
    if (this.manual || !player || !Number.isFinite(player.position) || !(player.speed > 0)) return false;
    const old = this.player;
    if (old && (old.playerId !== player.playerId || player.stamp < old.stamp)) return false;
    if (!old || old.paused !== player.paused ||
        Math.abs(player.position - old.position) > 0.001) this.lastMotion = now;
    if (old?.paused && !player.paused) this.lastSound = this.lastFrame = now;
    this.lastSeen = now;
    this.player = player;
    return true;
  }

  signal(now, rms, frameCount) {
    if (rms > 0.001) this.lastSound = now;
    if (frameCount !== this.frameCount) this.lastFrame = now;
    this.frameCount = frameCount;
  }

  check(now) {
    const age = now - this.lastSeen;
    const player = this.manual || age >= 5 ? null : this.player ?? null;
    const idle = now - this.lastMotion;
    let state = "playing", stop = null;
    if (this.manual) {
      state = "manual-capture";
    } else if (!player) {
      state = "unknown";
      if (age >= 60) stop = "unknown-timeout";
    } else if (player.ended) {
      state = stop = "ended";
    } else if (player.paused) {
      state = "paused";
      if (idle >= 180) stop = "pause-timeout";
    } else {
      if (idle >= 6) state = "stalled";
      else if (player.seeking) state = "seeking";
      else if (player.waiting) state = "waiting";
      if (idle >= 90) stop = "stall-timeout";
    }
    const warnings = [];
    if (player?.muted) warnings.push("muted");
    if (!player?.paused && !player?.ended) {
      if (now - this.lastSound >= 10) warnings.push("silent");
      if (this.frameCount != null && now - this.lastFrame >= 12) warnings.push("frozen");
    }
    return {player, state, warnings, stop};
  }
}

export class Segment {
  constructor(info, player, now) {
    const speed = player?.speed ?? null;
    this.origin = now;
    this.review = ![1, 1.25, 1.5, 1.75, 2].includes(speed);
    this.data = {
      ...info, id: String(Date.now()) + String(crypto.getRandomValues(new Uint32Array(1))[0]).padStart(10, "0"),
      startedAt: new Date().toISOString(), speed, frames: [], events: [], warnings: []
    };
    this.log("start", player, now);
  }

  signal(rms, warnings) {
    this.peakRms = Math.max(this.peakRms ?? 0, rms);
    for (const code of warnings) {
      if (!this.data.warnings.includes(code)) this.data.warnings.push(code);
    }
  }

  log(type, player, now) {
    const position = player?.position ?? null;
    if (position == null) this.review = true;
    this.data.events.push({
      type, elapsed: now - this.origin, position,
      speed: player?.speed ?? null, paused: player ? player.paused || player.waiting || player.seeking || false : null,
      muted: player?.muted ?? null, seeking: player?.seeking ?? null,
      waiting: player?.waiting ?? null, duration: player?.duration ?? null
    });
  }

  frame(jpeg, player, now) {
    const elapsed = now - this.origin;
    const mediaTime = player?.position ?? null;
    if (mediaTime == null) this.review = true;
    this.data.frames.push({
      id: this.data.id + "-" + this.data.frames.length, elapsed, mediaTime, jpeg,
      // v0.3.1 selects screenshots on the restored audio clock.
      seconds: this.data.speed == null ? null : elapsed * this.data.speed
    });
  }

  close(reason, player, now) {
    this.log(reason, player, now);
    this.data.reason = reason;
    this.data.duration = now - this.origin;
    if (this.data.duration >= 10 && this.peakRms <= 0.001) {
      this.data.warnings.push("no-sound");
      this.review = true;
    }
    this.data.review = this.review;
  }
}
