// Rear camera with max practical resolution, continuous AF, tap-to-focus, torch and zoom.
export class Camera {
  constructor(video) { this.video = video; this.stream = null; this.track = null; this.caps = {}; this.torchOn = false; }

  async start({ hiRes = false } = {}) {
    this.stop();
    const size = hiRes ? { width: { ideal: 3840 }, height: { ideal: 2160 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } };
    const base = { facingMode: { ideal: 'environment' }, frameRate: { ideal: 30 }, ...size };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { ...base, advanced: [{ focusMode: 'continuous' }] }, audio: false });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    }
    this.track = this.stream.getVideoTracks()[0];
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play().catch(() => {});
    await new Promise(r => (this.video.videoWidth ? r() : this.video.addEventListener('loadedmetadata', r, { once: true })));
    this.caps = (this.track.getCapabilities && this.track.getCapabilities()) || {};
    if (this.caps.focusMode && this.caps.focusMode.includes('continuous')) {
      await this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    this.torchOn = false;
    return this.info();
  }

  info() {
    const s = (this.track && this.track.getSettings && this.track.getSettings()) || {};
    return {
      width: this.video.videoWidth, height: this.video.videoHeight,
      torch: !!this.caps.torch,
      zoom: this.caps.zoom ? { min: this.caps.zoom.min, max: this.caps.zoom.max, step: this.caps.zoom.step || 0.1, value: s.zoom || this.caps.zoom.min } : null,
      focus: this.caps.focusMode || []
    };
  }

  async setTorch(on) {
    if (!this.track || !this.caps.torch) return false;
    try { await this.track.applyConstraints({ advanced: [{ torch: on }] }); this.torchOn = on; return true; } catch { return false; }
  }

  async setZoom(z) {
    if (!this.track || !this.caps.zoom) return;
    await this.track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
  }

  // x, y normalized 0..1 in video frame
  async focusAt(x, y) {
    if (!this.track) return;
    const modes = this.caps.focusMode || [];
    const c = {};
    if (this.caps.pointsOfInterest || 'pointsOfInterest' in (this.track.getSettings() || {})) c.pointsOfInterest = [{ x, y }];
    if (modes.includes('single-shot')) c.focusMode = 'single-shot';
    else if (modes.includes('manual') && modes.includes('continuous')) c.focusMode = 'continuous';
    try { await this.track.applyConstraints({ advanced: [c] }); } catch {}
    if (modes.includes('continuous') && c.focusMode === 'single-shot') {
      clearTimeout(this._refocus);
      this._refocus = setTimeout(() => this.track && this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 2500);
    }
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null; this.track = null;
  }
}
