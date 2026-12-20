// AIRA UI 사운드 — 공항처럼 차분하고 고급스럽게, 유리처럼 맑은 소리
// 소리 파일 없이 Web Audio로 그 자리에서 합성 (가산 합성 + 엔벨로프 + 필터 + 잔향)
//
// 설계 원칙
// - 모든 음은 C 장조 펜타토닉(C D E G A) 안에서 → 어떤 소리가 겹쳐도 어울림
// - 유리 같은 음색: 사인파 기본음 + 약하게 어긋난 높은 배음(유리잔을 쳤을 때처럼)
// - 짝이 되는 소리는 방향을 맞춤: 열기↑ / 닫기↓, 더하기 높게 / 빼기 낮게
// - 공항 안내 차임을 부드럽게 바꾼 '딩-동(-댕)'을 AIRA의 알림·도착 모티브로 사용

export type SoundName =
  | 'open' // 화면 열기 / 다음 화면
  | 'close' // 닫기
  | 'back' // 뒤로
  | 'next' // 예약 단계 넘어가기
  | 'tab' // 탭 전환
  | 'key' // 키 입력
  | 'drag' // 끌기 시작
  | 'drop' // 놓기
  | 'scanStep' // 스캔 중 반짝임 (반복)
  | 'success' // 스캔 완료
  | 'tickUp' // 다이얼 한 칸 위로
  | 'tickDown' // 다이얼 한 칸 아래로
  | 'sheetOpen' // 바텀시트 올라옴
  | 'sheetClose' // 바텀시트 내려감
  | 'plus' // 인원 +
  | 'minus' // 인원 −
  | 'error' // 한도 초과 (부정 피드백)
  | 'warning' // 아직 진행할 수 없음 (경고)
  | 'booked' // 예약 완료
  | 'notify' // 잠금화면 알림 (벨소리 역할)
  | 'openNotif' // 알림 눌러 앱 열기
  | 'countdown' // 남은 시간 줄어듦
  | 'arrive' // 차량 도착 (알람 역할)
  | 'expand' // 펼치기
  | 'collapse' // 접기
  | 'carArrive' // 예약 완료 화면에 차가 들어와 멈춤

// 음 이름 → 주파수 (A4 = 440 Hz)
const NOTE: Record<string, number> = {}
;(['C', 'D', 'E', 'G', 'A'] as const).forEach((n, i) => {
  const semis = [0, 2, 4, 7, 9][i]
  for (let oct = 3; oct <= 7; oct++) {
    NOTE[`${n}${oct}`] = 440 * Math.pow(2, (semis + (oct + 1) * 12 - 69) / 12)
  }
})

type Out = { ctx: BaseAudioContext; dry: AudioNode; wet: AudioNode }

// 유리 같은 한 음: 기본음 + 약하게 어긋난 배음들, 부드러운 시작과 자연스러운 감쇠
function glass(o: Out, freq: number, t: number, opts: { dur?: number; gain?: number; wet?: number; bright?: number } = {}) {
  const { ctx } = o
  const dur = opts.dur ?? 0.6
  const gain = opts.gain ?? 0.2
  const bright = opts.bright ?? 1
  // [배수, 크기, 감쇠 비율] — 높은 배음일수록 빨리 사라짐 (실제 유리/종처럼)
  const partials: [number, number, number][] = [
    [1, 1, 1],
    [2, 0.22 * bright, 0.6],
    [3.01, 0.08 * bright, 0.4],
    [4.17, 0.05 * bright, 0.25], // 살짝 어긋난 배음 → 유리 특유의 '팅'
  ]
  const env = ctx.createGain()
  env.gain.setValueAtTime(0, t)
  env.gain.linearRampToValueAtTime(gain, t + 0.006) // 아주 짧지만 딱딱하지 않게
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  env.connect(o.dry)
  const send = ctx.createGain()
  send.gain.value = opts.wet ?? 0.35
  env.connect(send).connect(o.wet)

  for (const [ratio, amp, decay] of partials) {
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.value = freq * ratio
    const g = ctx.createGain()
    g.gain.setValueAtTime(amp, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur * decay)
    osc.connect(g).connect(env)
    osc.start(t)
    osc.stop(t + dur + 0.05)
  }
}

// 위아래로 미끄러지는 부드러운 음 (열기/닫기·다음 단계)
function glide(o: Out, from: number, to: number, t: number, dur: number, gain: number) {
  const { ctx } = o
  const osc = ctx.createOscillator()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(from, t)
  osc.frequency.exponentialRampToValueAtTime(to, t + dur * 0.6)
  const g = ctx.createGain()
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(gain, t + 0.02)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(g)
  g.connect(o.dry)
  const send = ctx.createGain()
  send.gain.value = 0.3
  g.connect(send).connect(o.wet)
  osc.start(t)
  osc.stop(t + dur + 0.05)
}

// 숨결 같은 바람 소리 (끌기·시트) — 노이즈를 필터로 걸러 높낮이가 움직이게
function breath(o: Out, t: number, dur: number, fromHz: number, toHz: number, gain: number) {
  const { ctx } = o
  const len = Math.ceil(ctx.sampleRate * (dur + 0.05))
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
  const src = ctx.createBufferSource()
  src.buffer = buf
  const bp = ctx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.Q.value = 1.2
  bp.frequency.setValueAtTime(fromHz, t)
  bp.frequency.exponentialRampToValueAtTime(toHz, t + dur)
  const g = ctx.createGain()
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(gain, t + dur * 0.35)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(bp).connect(g).connect(o.dry)
  src.start(t)
  src.stop(t + dur + 0.05)
}

// 아주 짧은 클릭 (다이얼·키 입력)
function click(o: Out, freq: number, t: number, gain: number, dur = 0.025) {
  const { ctx } = o
  const osc = ctx.createOscillator()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, t)
  osc.frequency.exponentialRampToValueAtTime(freq * 0.7, t + dur)
  const g = ctx.createGain()
  g.gain.setValueAtTime(gain, t)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(g).connect(o.dry)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

// 둔하고 낮은 '툭' (부정 피드백) — 놀라지 않게 고음을 깎은 삼각파
function thud(o: Out, freq: number, t: number, gain: number) {
  const { ctx } = o
  const osc = ctx.createOscillator()
  osc.type = 'triangle'
  osc.frequency.setValueAtTime(freq, t)
  osc.frequency.exponentialRampToValueAtTime(freq * 0.85, t + 0.12)
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 900
  const g = ctx.createGain()
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(gain, t + 0.008)
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16)
  osc.connect(lp).connect(g).connect(o.dry)
  osc.start(t)
  osc.stop(t + 0.2)
}

// 차가 오른쪽에서 미끄러지듯 들어와 멈추는 소리
// 전기차처럼 조용한 낮은 울림 + 바람 소리, 오른쪽 → 가운데로 이동, 속도가 줄며 음이 살짝 내려감
function carGlide(o: Out, t: number) {
  const { ctx } = o
  const dur = 2.4
  const pan = ctx.createStereoPanner()
  pan.pan.setValueAtTime(0.85, t)
  pan.pan.linearRampToValueAtTime(0, t + dur * 0.85)
  const env = ctx.createGain()
  env.gain.setValueAtTime(0.0001, t)
  env.gain.exponentialRampToValueAtTime(0.11, t + 0.7)
  env.gain.linearRampToValueAtTime(0.07, t + 1.6)
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  pan.connect(env)
  env.connect(o.dry)
  const send = ctx.createGain()
  send.gain.value = 0.25
  env.connect(send).connect(o.wet)

  // 모터의 낮은 울림 (5도 화음, 고음은 깎아 부드럽게)
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 700
  lp.connect(pan)
  for (const [f, amp] of [
    [110, 0.6],
    [165.5, 0.35],
    [220.6, 0.15],
  ] as const) {
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(f * 1.12, t)
    osc.frequency.exponentialRampToValueAtTime(f, t + dur * 0.8) // 멈추면서 음이 내려앉음
    const g = ctx.createGain()
    g.gain.value = amp
    osc.connect(g).connect(lp)
    osc.start(t)
    osc.stop(t + dur + 0.05)
  }

  // 바퀴와 공기 소리 (노이즈를 걸러 높낮이가 내려가게)
  const len = Math.ceil(ctx.sampleRate * (dur + 0.05))
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
  const noise = ctx.createBufferSource()
  noise.buffer = buf
  const bp = ctx.createBiquadFilter()
  bp.type = 'bandpass'
  bp.Q.value = 0.7
  bp.frequency.setValueAtTime(1200, t)
  bp.frequency.exponentialRampToValueAtTime(350, t + dur)
  const ng = ctx.createGain()
  ng.gain.value = 0.35
  noise.connect(bp).connect(ng).connect(pan)
  noise.start(t)
  noise.stop(t + dur + 0.05)
}

// 각 이벤트의 소리 — t는 시작 시각
export const voices: Record<SoundName, (o: Out, t: number) => void> = {
  open: (o, t) => {
    glass(o, NOTE.G5, t, { dur: 0.35, gain: 0.12 })
    glass(o, NOTE.C6, t + 0.07, { dur: 0.5, gain: 0.14 })
  },
  close: (o, t) => {
    glass(o, NOTE.C6, t, { dur: 0.3, gain: 0.1 })
    glass(o, NOTE.G5, t + 0.07, { dur: 0.4, gain: 0.11 })
  },
  back: (o, t) => glide(o, NOTE.D6, NOTE.A5, t, 0.22, 0.08),
  next: (o, t) => {
    glide(o, NOTE.A5, NOTE.D6, t, 0.25, 0.07)
    glass(o, NOTE.D6, t + 0.08, { dur: 0.35, gain: 0.08 })
  },
  tab: (o, t) => glass(o, NOTE.E7, t, { dur: 0.09, gain: 0.11, wet: 0.15, bright: 0.5 }),
  key: (o, t) => click(o, 2200 + Math.random() * 500, t, 0.08, 0.018),
  drag: (o, t) => breath(o, t, 0.4, 500, 1400, 0.1),
  drop: (o, t) => {
    breath(o, t, 0.25, 1400, 600, 0.04)
    glass(o, NOTE.G6, t + 0.05, { dur: 0.15, gain: 0.05, bright: 0.4 })
  },
  scanStep: (o, t) => {
    const notes = [NOTE.E6, NOTE.G6, NOTE.A6, NOTE.C7]
    glass(o, notes[Math.floor(Math.random() * notes.length)], t, { dur: 0.5, gain: 0.06, wet: 0.6 })
  },
  success: (o, t) => {
    // 탑승권 스캔 완료 'All set!' — 경쾌하게 올라가는 '딩-동-댕~'
    // (도착 차임보다 한 옥타브 높고 빠르게 → 같은 가족이지만 더 가벼운 완료)
    glass(o, NOTE.C6, t, { dur: 0.45, gain: 0.12 })
    glass(o, NOTE.E6, t + 0.15, { dur: 0.45, gain: 0.12 })
    glass(o, NOTE.G6, t + 0.3, { dur: 1.3, gain: 0.15, wet: 0.5 })
    glass(o, NOTE.C5, t + 0.3, { dur: 1.2, gain: 0.05, bright: 0.2 })
  },
  tickUp: (o, t) => click(o, 1900, t, 0.08),
  tickDown: (o, t) => click(o, 1500, t, 0.08),
  sheetOpen: (o, t) => {
    breath(o, t, 0.35, 400, 1800, 0.05)
    glass(o, NOTE.C6, t + 0.15, { dur: 0.4, gain: 0.06 })
  },
  sheetClose: (o, t) => {
    breath(o, t, 0.3, 1800, 400, 0.045)
    glass(o, NOTE.G5, t + 0.1, { dur: 0.3, gain: 0.05 })
  },
  plus: (o, t) => glass(o, NOTE.D6, t, { dur: 0.3, gain: 0.11 }),
  minus: (o, t) => glass(o, NOTE.A5, t, { dur: 0.3, gain: 0.1 }),
  error: (o, t) => {
    thud(o, 196, t, 0.15)
    thud(o, 196, t + 0.13, 0.12)
  },
  warning: (o, t) => {
    glass(o, NOTE.A5, t, { dur: 0.18, gain: 0.09, bright: 0.3 })
    glass(o, NOTE.A5, t + 0.16, { dur: 0.22, gain: 0.09, bright: 0.3 })
  },
  booked: (o, t) => {
    // 화음이 위로 퍼지며 오래 남는, 가장 만족스러운 소리
    glass(o, NOTE.C6, t, { dur: 1.4, gain: 0.1 })
    glass(o, NOTE.E6, t + 0.06, { dur: 1.4, gain: 0.1 })
    glass(o, NOTE.G6, t + 0.12, { dur: 1.5, gain: 0.1 })
    glass(o, NOTE.C7, t + 0.2, { dur: 1.2, gain: 0.06, wet: 0.6 })
    glass(o, NOTE.C4, t, { dur: 1.6, gain: 0.08, bright: 0.2 })
  },
  notify: (o, t) => {
    // AIRA 차임 '딩-동'
    glass(o, NOTE.G5, t, { dur: 1.2, gain: 0.16, wet: 0.45 })
    glass(o, NOTE.E5, t + 0.32, { dur: 1.5, gain: 0.15, wet: 0.45 })
  },
  openNotif: (o, t) => {
    breath(o, t, 0.45, 600, 2400, 0.05)
    glass(o, NOTE.C6, t + 0.12, { dur: 0.6, gain: 0.1 })
    glass(o, NOTE.G6, t + 0.2, { dur: 0.7, gain: 0.07, wet: 0.5 })
  },
  countdown: (o, t) => glass(o, NOTE.A5, t, { dur: 0.6, gain: 0.09, wet: 0.5 }),
  arrive: (o, t) => {
    // AIRA 차임 전체 '딩-동-댕' + 바닥에 따뜻한 저음
    glass(o, NOTE.E5, t, { dur: 1.4, gain: 0.15, wet: 0.5 })
    glass(o, NOTE.G5, t + 0.34, { dur: 1.4, gain: 0.15, wet: 0.5 })
    glass(o, NOTE.C6, t + 0.68, { dur: 2.2, gain: 0.17, wet: 0.55 })
    glass(o, NOTE.C4, t + 0.68, { dur: 2.4, gain: 0.1, bright: 0.2 })
  },
  expand: (o, t) => glass(o, NOTE.E6, t, { dur: 0.15, gain: 0.09, bright: 0.4 }),
  collapse: (o, t) => glass(o, NOTE.C6, t, { dur: 0.15, gain: 0.09, bright: 0.4 }),
  carArrive: (o, t) => {
    carGlide(o, t)
    // 차가 멈추고 문 쪽이 빛날 때 맑은 한 음
    glass(o, NOTE.G6, t + 1.95, { dur: 0.9, gain: 0.06, wet: 0.6 })
  },
}

// 공항 같은 넓은 공간감: 짧게 퍼지는 잔향(노이즈를 감쇠시켜 만든 임펄스)
export function buildOutput(ctx: BaseAudioContext, destination: AudioNode): Out {
  const master = ctx.createGain()
  master.gain.value = 2.6 // 폰 스피커로 녹화해도 들리도록 전체를 키우고, 아래 압축기로 큰 소리만 눌러 줌
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -12
  comp.ratio.value = 4
  master.connect(comp).connect(destination)

  const seconds = 1.6
  const len = Math.floor(ctx.sampleRate * seconds)
  const ir = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch)
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3)
  }
  const reverb = ctx.createConvolver()
  reverb.buffer = ir
  const wetGain = ctx.createGain()
  wetGain.gain.value = 0.5
  reverb.connect(wetGain).connect(master)
  return { ctx, dry: master, wet: reverb }
}

let live: { ctx: AudioContext; out: Out } | null = null

function getLive() {
  if (!live) {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    live = { ctx, out: buildOutput(ctx, ctx.destination) }
  }
  return live
}

// 브라우저는 사용자가 한 번 터치해야 소리를 낼 수 있음 → 첫 터치에 소리 장치를 깨움
export function unlockSoundOnFirstGesture() {
  // iOS Safari·홈 화면 앱: 소리를 '미디어 재생'으로 다루게 함
  // → 무음 스위치와 상관없이 소리가 나고, 화면 기록에도 앱 소리로 함께 녹음됨
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
  if (session) session.type = 'playback'
  const unlock = () => {
    const { ctx } = getLive()
    if (ctx.state === 'suspended') void ctx.resume()
  }
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock)
}

const lastPlayed: Partial<Record<SoundName, number>> = {}
const MIN_GAP: Partial<Record<SoundName, number>> = { carArrive: 2, tickUp: 0.035, tickDown: 0.035, key: 0.02, error: 0.3, drag: 0.3 }

export function play(name: SoundName) {
  try {
    const { ctx, out } = getLive()
    if (ctx.state === 'suspended') void ctx.resume()
    const now = ctx.currentTime
    const gap = MIN_GAP[name]
    if (gap && now - (lastPlayed[name] ?? -1) < gap) return // 너무 빠르게 겹치지 않게
    lastPlayed[name] = now
    voices[name](out, now + 0.01)
  } catch {
    // 소리를 못 내는 환경에서도 앱은 그대로 동작
  }
}

// 스캔 중처럼 계속되는 소리: 시작하면 멈출 함수를 돌려줌
export function startLoop(name: SoundName, everyMs: number) {
  play(name)
  const id = window.setInterval(() => play(name), everyMs)
  return () => window.clearInterval(id)
}
