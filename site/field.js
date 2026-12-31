// The hero's backdrop: a field of dots that work travels across.
// Wires grow from the phone to each agent, sparks run along them, and every event sends a ripple through the dots.
const TAU = Math.PI * 2, GAP = 24, WIRE = .6, SAMPLES = 48
export const COLORS = { claude: '#e08a68', cursor: '#edecec', codex: '#8ea2ff', antigravity: '#4f9bff', opencode: '#a8a4a4', pi: '#6fcf97', ask: '#f0ad3d', deny: '#f58a83' }
const SPECTRUM = [COLORS.claude, COLORS.ask, COLORS.pi, COLORS.antigravity, COLORS.codex, '#e58ad0']
const ease = t => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3

// Points along a curve that leaves and arrives flat: sideways beside the phone, upwards above it.
function curve(from, to, tall) {
  const midX = (from.x + to.x) / 2, midY = (from.y + to.y) / 2
  const a = tall ? { x: from.x, y: midY } : { x: midX, y: from.y }, b = tall ? { x: to.x, y: midY } : { x: midX, y: to.y }
  return Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const t = i / SAMPLES, u = 1 - t
    const at = key => u ** 3 * from[key] + 3 * u * u * t * a[key] + 3 * u * t * t * b[key] + t ** 3 * to[key]
    return { x: at('x'), y: at('y') }
  })
}
const along = (points, t) => {
  const f = Math.min(1, Math.max(0, t)) * SAMPLES, i = Math.min(SAMPLES - 1, Math.floor(f)), p = points[i], q = points[i + 1]
  return { x: p.x + (q.x - p.x) * (f - i), y: p.y + (q.y - p.y) * (f - i) }
}

// `agents` are [id, parent id]. An agent without a parent hangs from the phone.
export function createField(canvas, agents) {
  const stage = canvas.parentElement, pen = canvas.getContext('2d')
  const phone = stage.querySelector('[data-phone]')
  let width = 0, height = 0, home = { x: 0, y: 0 }, wires = {}, spots = {}, tall = false
  let time = 0, ripples = [], sparks = [], pointer = null
  const started = {} // Agent -> when its wire began to grow.

  // Layout boxes ignore the phone's tilt and the agents' entrance, so wires don't chase them.
  const middle = node => {
    let x = node.offsetWidth / 2, y = node.offsetHeight / 2
    for (let at = node; at && at !== stage; at = at.offsetParent) { x += at.offsetLeft; y += at.offsetTop }
    return { x, y }
  }
  function measure() {
    const scale = Math.min(2, devicePixelRatio || 1)
    width = stage.clientWidth; height = stage.clientHeight
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
    pen.setTransform(scale, 0, 0, scale, 0, 0)
    home = middle(phone)
    spots = {}; wires = {}
    for (const [id] of agents) spots[id] = middle(stage.querySelector(`[data-agent=${id}]`))
    tall = Object.values(spots).every(spot => spot.y < home.y - phone.offsetHeight / 2)
    for (const [id, parent] of agents) {
      const to = spots[id], half = phone.offsetHeight / 2
      // Start behind the phone, level with the agent, so wires seem to come out of its edge.
      const from = parent ? spots[parent] : tall ? { x: home.x + (to.x - home.x) * .3, y: home.y - half + 12 } :
        { x: home.x, y: Math.max(home.y - half + 60, Math.min(home.y + half - 60, home.y + (to.y - home.y) * .55)) }
      wires[id] = curve(from, to, tall)
    }
    draw() // Resizing cleared it.
  }

  function dots() {
    const live = ripples.map(r => {
      const age = time - r.at, fade = 1 - age / r.life
      return { ...r, radius: age * r.speed, power: r.power * fade }
    })
    const quiet = new Path2D(), bright = []
    for (let gy = (height % GAP) / 2; gy < height; gy += GAP) for (let gx = (width % GAP) / 2; gx < width; gx += GAP) {
      let power = 0, color = '#fff', x = gx, y = gy
      for (const r of live) {
        const dx = gx - r.x, dy = gy - r.y, off = Math.hypot(dx, dy) - r.radius
        if (off > r.band * 2 || off < -r.band * 3) continue
        const hit = Math.exp(-((off / (off > 0 ? r.band * .6 : r.band * 1.3)) ** 2)) * r.power, far = Math.hypot(dx, dy) || 1
        x += dx / far * hit * 9; y += dy / far * hit * 9
        if (hit > power) {
          power = hit
          color = r.color || SPECTRUM[Math.floor(((Math.atan2(dy, dx) / TAU + 1 + r.radius / 2400) % 1) * SPECTRUM.length)]
        }
      }
      if (pointer) {
        const dx = gx - pointer.x, dy = gy - pointer.y, near = Math.exp(-(dx * dx + dy * dy) / 9000), far = Math.hypot(dx, dy) || 1
        x += dx / far * near * 7; y += dy / far * near * 7
        power = Math.max(power, near * .5)
      }
      if (power < .04) quiet.rect(x - 1, y - 1, 2, 2)
      else bright.push([x, y, power, color])
    }
    pen.globalAlpha = .15; pen.fillStyle = '#fff'; pen.fill(quiet)
    for (const [x, y, power, color] of bright) {
      const size = 2 + power * 3.2
      pen.globalAlpha = Math.min(1, .15 + power * 1.25); pen.fillStyle = color
      pen.fillRect(x - size / 2, y - size / 2, size, size)
    }
    pen.globalAlpha = 1
  }

  function draw() {
    pen.clearRect(0, 0, width, height)
    dots()
    pen.lineWidth = 1.5; pen.lineCap = 'round'
    for (const [id] of agents) {
      if (started[id] === undefined) continue
      const grown = ease((time - started[id]) / WIRE), points = wires[id], end = along(points, grown)
      pen.strokeStyle = '#ffffff30'
      pen.beginPath(); pen.moveTo(points[0].x, points[0].y)
      for (let i = 1; i <= grown * SAMPLES; i++) pen.lineTo(points[i].x, points[i].y)
      pen.lineTo(end.x, end.y); pen.stroke()
    }
    pen.globalCompositeOperation = 'lighter'
    for (const spark of sparks) {
      const t = (time - spark.at) / spark.life, points = wires[spark.id], at = n => along(points, spark.back ? 1 - n : n)
      pen.strokeStyle = spark.color
      for (let i = 0; i < 14; i++) { // A tail that thins out behind the head.
        const a = at(t - i * .016), b = at(t - (i + 1) * .016)
        pen.globalAlpha = (1 - i / 14) ** 2; pen.lineWidth = 3 * (1 - i / 18)
        pen.beginPath(); pen.moveTo(a.x, a.y); pen.lineTo(b.x, b.y); pen.stroke()
      }
      const head = at(t), glow = pen.createRadialGradient(head.x, head.y, 0, head.x, head.y, 18)
      glow.addColorStop(0, spark.color); glow.addColorStop(1, 'transparent')
      pen.globalAlpha = .55; pen.fillStyle = glow; pen.fillRect(head.x - 18, head.y - 18, 36, 36)
    }
    pen.globalCompositeOperation = 'source-over'; pen.globalAlpha = 1
  }

  const spot = id => id ? spots[id] : home
  const ripple = (id, color, more) => ripples.push({ ...spot(id), color, at: time, speed: 300, life: 1.8, band: 42, power: .95, ...more })
  return {
    measure, draw, ripple,
    point(at) { pointer = at },
    busy: () => ripples.length + sparks.length > 0,
    spawn(id) { started[id] = time },
    spark(id, back, color = COLORS[id]) { sparks.push({ id, back, color, at: time, life: .9 }) },
    reset() { for (const id in started) delete started[id]; ripples = []; sparks = [] },
    // Draws every wire at once, for people who prefer less motion.
    settle() { for (const [id] of agents) started[id] = time - 10; ripples = []; sparks = []; draw() },
    tick(seconds) {
      time += seconds
      ripples = ripples.filter(r => time - r.at < r.life)
      sparks = sparks.filter(s => time - s.at < s.life)
      draw()
    },
  }
}
