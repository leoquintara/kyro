export interface CursorTarget {
  x: number;
  y: number;
}

export function cursorTarget(
  x: number,
  y: number,
  viewportWidth: number,
  anchorY = 22,
  downwardRange = 240,
): CursorTarget {
  const halfWidth = Math.max(1, viewportWidth / 2);
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  const deltaY = y - anchorY;
  const upwardRange = Math.max(anchorY, 18);
  return {
    x: clamp((x - halfWidth) / halfWidth),
    y: clamp(deltaY / (deltaY < 0 ? upwardRange : downwardRange)),
  };
}
