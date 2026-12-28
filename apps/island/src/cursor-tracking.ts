export interface CursorTarget {
  x: number;
  y: number;
}

export function cursorTarget(
  x: number,
  y: number,
  viewportWidth: number,
  anchorY = 40,
  verticalRange = 500,
): CursorTarget {
  const halfWidth = Math.max(1, viewportWidth / 2);
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  return {
    x: clamp((x - halfWidth) / halfWidth),
    y: clamp((y - anchorY) / verticalRange),
  };
}
