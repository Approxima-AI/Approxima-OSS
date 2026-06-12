/** Compute a clamped clip rect for a region screenshot centered on (x, y). */
export function clampRegion(
  x: number,
  y: number,
  vpWidth: number,
  vpHeight: number,
  cropW = 400,
  cropH = 400,
): { x: number; y: number; width: number; height: number } {
  const left = Math.max(0, Math.min(x - cropW / 2, vpWidth - cropW));
  const top = Math.max(0, Math.min(y - cropH / 2, vpHeight - cropH));
  return {
    x: left,
    y: top,
    width: Math.min(cropW, vpWidth),
    height: Math.min(cropH, vpHeight),
  };
}
