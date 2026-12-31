// scoreboard-ocr: Apple Vision text reader for Overwatch post-match screenshots.
// Usage: scoreboard-ocr <image> [--job x,y,w,h,scale[,mode]]... [--color x,y,w,h]...
// All rectangles are in PANEL pixels. The panel is the game picture: at most 2560 px wide at the
// image's left edge, starting at the first non-black row (the screenshot also holds other desktop
// windows to the right, which are ignored). A --job crops that rectangle, upscales it by `scale`
// and reads it; item boxes come back in panel pixels. Without any --job the whole panel is read once.
// --color returns the mean RGB of a rectangle.
// --tint x,y,w,h counts bright green pixels, bright red pixels and all pixels of a rectangle (the sign colour of a gain or a loss). A job with mode 3 keeps the near-white pixels with a cut-off that follows the brightest pixel of the crop. A job with mode 2 keeps only those green and red pixels, drawn black on white.
// --lglyphs x,y,w,h[,cut] is --glyphs with the cut-off at `cut` (default 125) instead of 175 (the dim zeros of the Teams page reach only about 180 in their thinnest strokes).
// --tglyphs x,y,w,h is --glyphs for the bright green and red pixels (the hero SR change on the Rank page).
// --glyphs x,y,w,h returns the connected near-white blobs in a rectangle (the game's digits), left to right, each with its box and an 8x12 coverage bitmap.
// Output: one JSON object on stdout.
import Foundation
import Vision
import ImageIO
import CoreGraphics

func fail(_ m: String, _ code: Int32) -> Never { fputs(m + "\n", stderr); exit(code) }
let args = Array(CommandLine.arguments.dropFirst())
guard let path = args.first else { fail("usage: scoreboard-ocr <image> [--job x,y,w,h,scale[,mode]]... [--color x,y,w,h]...", 64) }
guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
      let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot open image", 2) }
let W = img.width, H = img.height

let cs = CGColorSpaceCreateDeviceRGB()
var pix = [UInt8](repeating: 0, count: W * H * 4)
let okCtx = pix.withUnsafeMutableBytes { p -> Bool in
  guard let ctx = CGContext(data: p.baseAddress, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H)); return true
}
if !okCtx { fail("cannot render image", 2) }

let panelW = min(W, 2560)
var top = 0
rowLoop: for y in 0..<H {
  var sum = 0
  var x = 0
  while x < panelW { let o = (y * W + x) * 4; sum += Int(pix[o]) + Int(pix[o+1]) + Int(pix[o+2]); x += 4 }
  if Double(sum) / Double(panelW / 4 * 3) > 2.0 { top = y; break rowLoop }
}
let panelH = min(1440, H - top)

func parse(_ s: String, _ n: Int) -> [Double] {
  let v = s.split(separator: ",").compactMap { Double($0) }
  if v.count != n { fail("bad rect: \(s)", 64) }
  return v
}

func ocr(_ cg: CGImage) -> [VNRecognizedTextObservation] {
  let r = VNRecognizeTextRequest()
  r.recognitionLevel = .accurate; r.usesLanguageCorrection = false; r.recognitionLanguages = ["en-US"]
  do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([r]) } catch { fail("vision error: \(error)", 3) }
  return r.results ?? []
}

let PAD = 24
/// mode 1: keep only near-white pixels (the game's digits) and draw them black on white, which Vision reads best.
/// 1 = bright green (a gain), 2 = bright red or pink (a loss), 0 = neither.
func tintOf(_ r: Int, _ g: Int, _ b: Int) -> Int {
  if g >= 170 && r <= 150 && b <= 150 && g - max(r, b) >= 60 { return 1 }
  if r >= 200 && g <= 130 && r - g >= 90 && r - b >= 40 { return 2 }
  return 0
}
func binarize(_ cg: CGImage, _ mode: Double = 1) -> CGImage? {
  let w = cg.width, h = cg.height
  var buf = [UInt8](repeating: 0, count: w * h * 4)
  let ok = buf.withUnsafeMutableBytes { p -> Bool in
    guard let ctx = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h)); return true
  }
  if !ok { return nil }
  // mode 3: the cut-off follows the brightest pixel of the crop (some screenshots are dimmer: the white digits peak near 170 instead of 255).
  var cut = 175
  if mode == 3 { var peak = 0; for i in 0..<(w * h) { let o = i * 4; peak = max(peak, Int(min(buf[o], buf[o+1], buf[o+2]))) }; cut = max(110, peak - 45) }
  for i in 0..<(w * h) { let o = i * 4; let m = min(buf[o], buf[o+1], buf[o+2]); var v: UInt8 = Int(m) >= cut ? 0 : 255; if mode == 2 { v = tintOf(Int(buf[o]), Int(buf[o+1]), Int(buf[o+2])) != 0 ? 0 : 255 }; buf[o] = v; buf[o+1] = v; buf[o+2] = v; buf[o+3] = 255 }
  return buf.withUnsafeMutableBytes { p -> CGImage? in
    CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()
  }
}

func deslant(_ cg: CGImage, _ k: Double) -> CGImage? {
  let w = cg.width, h = cg.height
  let ow = w + Int(k * Double(h)) + 1
  guard let ctx = CGContext(data: nil, width: ow, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
  ctx.setFillColor(CGColor(red: 0.1, green: 0.1, blue: 0.1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: ow, height: h))
  ctx.interpolationQuality = .high
  ctx.concatenate(CGAffineTransform(a: 1, b: 0, c: CGFloat(-k), d: 1, tx: CGFloat(k * Double(h)), ty: 0))
  ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage()
}

func crop(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ scale: Double) -> CGImage? {
  let rx = max(0, Int(x)), ry = max(0, Int(y) + top)
  let rw = min(Int(w), W - rx), rh = min(Int(h), H - ry)
  if rw <= 0 || rh <= 0 { return nil }
  guard let c = img.cropping(to: CGRect(x: rx, y: ry, width: rw, height: rh)) else { return nil }
  if scale == 1 { return c }
  let ow = Int(Double(rw) * scale) + PAD * 2, oh = Int(Double(rh) * scale) + PAD * 2
  guard let ctx = CGContext(data: nil, width: ow, height: oh, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
  ctx.interpolationQuality = .high
  ctx.setFillColor(CGColor(red: 0.1, green: 0.1, blue: 0.1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: ow, height: oh))
  ctx.draw(c, in: CGRect(x: PAD, y: PAD, width: Int(Double(rw) * scale), height: Int(Double(rh) * scale)))
  return ctx.makeImage()
}

var jobs: [[Double]] = []
var colors: [[Double]] = []
var glyphRects: [[Double]] = []
var tintRects: [[Double]] = []
var i = 1
while i < args.count {
  if args[i] == "--job", i + 1 < args.count { var v = args[i+1].split(separator: ",").compactMap { Double($0) }; if v.count == 5 { v.append(0) }; if v.count != 6 { fail("bad rect: \(args[i+1])", 64) }; jobs.append(v); i += 2 }
  else if args[i] == "--color", i + 1 < args.count { colors.append(parse(args[i+1], 4)); i += 2 }
  else if args[i] == "--glyphs", i + 1 < args.count { glyphRects.append(parse(args[i+1], 4) + [0, 175]); i += 2 }
  else if args[i] == "--tglyphs", i + 1 < args.count { glyphRects.append(parse(args[i+1], 4) + [1, 175]); i += 2 }
  else if args[i] == "--lglyphs", i + 1 < args.count { var v = args[i+1].split(separator: ",").compactMap { Double($0) }; if v.count == 4 { v.append(125) }; if v.count != 5 { fail("bad rect: \(args[i+1])", 64) }; glyphRects.append([v[0], v[1], v[2], v[3], 2, v[4]]); i += 2 }
  else if args[i] == "--tint", i + 1 < args.count { tintRects.append(parse(args[i+1], 4)); i += 2 }
  else { fail("bad argument \(args[i])", 64) }
}
if jobs.isEmpty && colors.isEmpty && glyphRects.isEmpty && tintRects.isEmpty { jobs.append([0, 0, Double(panelW), Double(panelH), 1, 0]) }

var outJobs: [[String: Any]] = []
for j in jobs {
  var items: [[String: Any]] = []
  let pad = j[4] == 1 ? 0.0 : Double(PAD)
  if var cg = crop(j[0], j[1], j[2], j[3], j[4]) {
    if j[5] >= 1 && j[5] <= 3, let b = binarize(cg, j[5]) { cg = b }
    // mode 5, 6, 7: de-slant the italic game font before reading (shear 0.15, 0.20, 0.25 to the left at the top)
    if j[5] >= 5 && j[5] <= 7, let b = deslant(cg, [0.15, 0.20, 0.25][Int(j[5]) - 5]) { cg = b }
    let cw = Double(cg.width), ch = Double(cg.height)
    for o in ocr(cg) {
      guard let c = o.topCandidates(1).first else { continue }
      let b = o.boundingBox
      let px = b.minX * cw, py = (1 - b.maxY) * ch, pw = b.width * cw, ph = b.height * ch
      items.append(["t": c.string, "c": c.confidence,
                    "x": j[0] + (px - pad) / j[4], "y": j[1] + (py - pad) / j[4], "w": pw / j[4], "h": ph / j[4]])
    }
  }
  outJobs.append(["rect": j, "items": items])
}
var outColors: [[Double]] = []
for c in colors {
  var r = 0, g = 0, b = 0, n = 0
  let x0 = max(0, Int(c[0])), y0 = max(0, Int(c[1]) + top)
  let x1 = min(W, x0 + Int(c[2])), y1 = min(H, y0 + Int(c[3]))
  if x0 < x1 && y0 < y1 {
    for y in y0..<y1 { for x in x0..<x1 { let o = (y * W + x) * 4; r += Int(pix[o]); g += Int(pix[o+1]); b += Int(pix[o+2]); n += 1 } }
  }
  outColors.append(n > 0 ? [Double(r)/Double(n), Double(g)/Double(n), Double(b)/Double(n)] : [0, 0, 0])
}
var outGlyphs: [[[String: Any]]] = []
for g in glyphRects {
  let x0 = max(0, Int(g[0])), y0 = max(0, Int(g[1]) + top)
  let x1 = min(W, x0 + Int(g[2])), y1 = min(H, y0 + Int(g[3]))
  let gw = x1 - x0, gh = y1 - y0
  var comps: [[String: Any]] = []
  if gw > 0 && gh > 0 {
    var mask = [Bool](repeating: false, count: gw * gh)
    for y in 0..<gh { for x in 0..<gw { let o = ((y0 + y) * W + (x0 + x)) * 4; mask[y * gw + x] = g[4] == 1 ? tintOf(Int(pix[o]), Int(pix[o+1]), Int(pix[o+2])) != 0 : Int(min(pix[o], pix[o+1], pix[o+2])) >= (g[4] == 2 ? Int(g[5]) : 175) } }
    var seen = [Bool](repeating: false, count: gw * gh)
    for sy in 0..<gh { for sx in 0..<gw {
      let si = sy * gw + sx
      if !mask[si] || seen[si] { continue }
      var stack = [si]; seen[si] = true
      var minx = sx, maxx = sx, miny = sy, maxy = sy
      var pts: [Int] = []
      while let c = stack.popLast() {
        pts.append(c)
        let cx = c % gw, cy = c / gw
        minx = min(minx, cx); maxx = max(maxx, cx); miny = min(miny, cy); maxy = max(maxy, cy)
        for (dx, dy) in [(1,0),(-1,0),(0,1),(0,-1),(1,1),(-1,-1),(1,-1),(-1,1)] {
          let nx = cx + dx, ny = cy + dy
          if nx < 0 || ny < 0 || nx >= gw || ny >= gh { continue }
          let ni = ny * gw + nx
          if mask[ni] && !seen[ni] { seen[ni] = true; stack.append(ni) }
        }
      }
      // Digits are about 0.75 as wide as tall. At the low cut-off two touching digits can merge into one blob; split such a blob at the weakest column of its middle third.
      func pieces(_ p: [Int]) -> [[Int]] {
        var mnx = Int.max, mxx = 0, mny = Int.max, mxy = 0
        for q in p { let cx = q % gw, cy = q / gw; mnx = min(mnx, cx); mxx = max(mxx, cx); mny = min(mny, cy); mxy = max(mxy, cy) }
        let w = mxx - mnx + 1, h = mxy - mny + 1
        if g[4] != 2 || w * 10 <= h * 12 || w < 12 { return [p] }
        var col = [Int](repeating: 0, count: w)
        for q in p { col[q % gw - mnx] += 1 }
        var cut = w / 2, best = Int.max
        for c in (w * 3 / 10)...(w * 7 / 10) { if col[c] < best { best = col[c]; cut = c } }
        let left = p.filter { $0 % gw - mnx < cut }, right = p.filter { $0 % gw - mnx >= cut }
        if left.isEmpty || right.isEmpty { return [p] }
        return pieces(left) + pieces(right)
      }
      for piece in pieces(pts) {
        var minx = Int.max, maxx = 0, miny = Int.max, maxy = 0
        for q in piece { let cx = q % gw, cy = q / gw; minx = min(minx, cx); maxx = max(maxx, cx); miny = min(miny, cy); maxy = max(maxy, cy) }
        let bw = maxx - minx + 1, bh = maxy - miny + 1
        if bw < 2 || bh < 4 || piece.count < 8 { continue }
        var inBlob = Set<Int>(); for p in piece { inBlob.insert((p / gw - miny) * bw + (p % gw - minx)) }
        var bits = [Double](repeating: 0, count: 96)
        for by in 0..<12 { for bx in 0..<8 {
          let sx0 = bx * bw / 8, sx1 = max(sx0 + 1, (bx + 1) * bw / 8)
          let sy0 = by * bh / 12, sy1 = max(sy0 + 1, (by + 1) * bh / 12)
          var on = 0, tot = 0
          for yy in sy0..<min(sy1, bh) { for xx in sx0..<min(sx1, bw) { tot += 1; if inBlob.contains(yy * bw + xx) { on += 1 } } }
          bits[by * 8 + bx] = tot > 0 ? (Double(on) / Double(tot) * 255).rounded() : 0
        } }
        comps.append(["x": Double(x0 + minx), "y": Double(y0 - top + miny), "w": bw, "h": bh, "bits": bits])
      }
    } }
    comps.sort { ($0["x"] as! Double) < ($1["x"] as! Double) }
  }
  outGlyphs.append(comps)
}
var outTints: [[Int]] = []
for c in tintRects {
  var green = 0, red = 0, n = 0
  let x0 = max(0, Int(c[0])), y0 = max(0, Int(c[1]) + top)
  let x1 = min(W, x0 + Int(c[2])), y1 = min(H, y0 + Int(c[3]))
  if x0 < x1 && y0 < y1 {
    for y in y0..<y1 { for x in x0..<x1 { let o = (y * W + x) * 4; let t = tintOf(Int(pix[o]), Int(pix[o+1]), Int(pix[o+2])); if t == 1 { green += 1 } else if t == 2 { red += 1 }; n += 1 } }
  }
  outTints.append([green, red, n])
}
let result: [String: Any] = ["tints": outTints, "w": W, "h": H, "panel": ["x": 0, "y": top, "w": panelW, "h": panelH], "jobs": outJobs, "colors": outColors, "glyphs": outGlyphs]
print(String(data: try! JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
